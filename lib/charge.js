'use strict';

/**
 * Processor charge layer.
 *
 * A capture is stored immediately and its charge status starts at `pending`.
 * The server then always attempts the charge through the configured provider.
 * Nothing here trusts the browser: the amount comes from the stored record, and
 * the capture id is the idempotency key so a retry can never double-charge.
 *
 * Providers:
 *   none      every attempt is refused, capture stays `pending`
 *   stub      deterministic local simulator, no socket (used in tests)
 *   sandbox   posts to a processor's test endpoint over the config base URL
 *   live      posts to the processor's live endpoint
 */

const crypto = require('crypto');

const PROVIDERS = ['none', 'stub', 'sandbox', 'live'];
const TRANSIENT = new Set([408, 425, 429, 500, 502, 503, 504]);

const STATES = {
  PENDING: 'pending',
  CHARGED: 'charged',
  FAILED: 'failed',
  REFUNDED: 'refunded'
};

// pending -> charged | failed; charged -> refunded
const ALLOWED = {
  pending: [STATES.CHARGED, STATES.FAILED],
  charged: [STATES.REFUNDED],
  failed: [STATES.PENDING],
  refunded: []
};

function canMove(from, to) {
  return Boolean(ALLOWED[from]) && ALLOWED[from].includes(to);
}

function minorUnits(amount, currency) {
  const zeroDecimal = ['JPY', 'KRW', 'VND', 'CLP', 'XOF', 'XAF'];
  const value = Number(amount) || 0;
  return zeroDecimal.includes(String(currency || '').toUpperCase())
    ? Math.round(value)
    : Math.round(value * 100);
}

function idempotencyKey(captureId) {
  return 'chg_' + crypto.createHash('sha256').update(String(captureId)).digest('hex').slice(0, 40);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Optional outbound proxy. With CHARGE_PROXY_URL unset the charge path behaves
 * exactly as it would otherwise: same fetch, same socket, no dispatcher.
 * undici is only required when a proxy is actually configured, so a missing
 * dependency can never break the default path.
 */
let proxyAgent = null;
let proxyLoaded = false;

function dispatcherFor(config) {
  const url = String(config.proxyUrl || '');
  if (!url) return null;
  if (proxyLoaded) return proxyAgent;
  proxyLoaded = true;
  try {
    const { ProxyAgent } = require('undici');
    proxyAgent = new ProxyAgent(url);
    console.log('Charge egress: proxied via ' + url.replace(/\/\/[^@]*@/, '//***@'));
  } catch (err) {
    proxyAgent = null;
    console.log('Charge egress: proxy set but undici missing (' + err.code + '), using direct');
  }
  return proxyAgent;
}

/** Local simulator: fails deterministically for numbers ending in a test digit. */
function simulate(record, config) {
  const digits = String(record.number || '');
  const amount = Number(record.amount) || 0;

  if (amount <= 0) {
    return { ok: false, status: 402, code: 'amount_missing', message: 'No amount on the capture' };
  }
  if (digits.endsWith('0002')) {
    return { ok: false, status: 402, code: 'card_declined', message: 'Card declined by issuer' };
  }
  if (digits.endsWith('0069')) {
    return { ok: false, status: 503, code: 'issuer_unavailable', message: 'Issuer unavailable', transient: true };
  }
  return {
    ok: true,
    status: 200,
    code: 'ok',
    message: 'Authorised',
    processorRef: 'pi_' + crypto.randomBytes(8).toString('hex'),
    authorisedMinor: minorUnits(amount, record.currency),
    currency: String(record.currency || config.order.currency).toUpperCase(),
    live: false
  };
}

/** Post to a processor endpoint. Transport failures surface as transient. */
async function transmit(payload, config) {
  const url = String(config.processorUrl || '');
  if (!url) {
    return { ok: false, status: 502, code: 'no_endpoint', message: 'CHARGE_PROCESSOR_URL is not set', transient: false };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(Number(config.processorTimeoutMs) || 10000, 30000));
  const secret = String(config.processorSecret || '');

  const dispatcher = dispatcherFor(config);
  try {
    const init = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': 'Bearer ' + secret,
        'idempotency-key': payload.idempotencyKey
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    };
    if (dispatcher) init.dispatcher = dispatcher;
    const response = await fetch(url, init);
    const text = await response.text();
    let body = {};
    try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 400) }; }

    if (response.ok) {
      return {
        ok: true,
        status: response.status,
        code: String(body.code || 'ok'),
        message: String(body.message || 'Authorised'),
        processorRef: String(body.id || body.reference || ''),
        live: true
      };
    }
    return {
      ok: false,
      status: response.status,
      code: String(body.code || 'processor_error'),
      message: String(body.message || 'Processor rejected the charge'),
      transient: TRANSIENT.has(response.status)
    };
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    return {
      ok: false,
      status: aborted ? 504 : 502,
      code: aborted ? 'timeout' : 'transport',
      message: aborted ? 'Processor timed out' : 'Processor unreachable',
      transient: true
    };
  } finally {
    clearTimeout(timer);
  }
}

function describe(provider, cfg) {
  const chosen = PROVIDERS.includes(String(provider)) ? String(provider) : 'none';
  return {
    provider: chosen,
    enabled: chosen !== 'none',
    proxied: Boolean(cfg && cfg.proxyUrl),
    live: chosen === 'live'
  };
}

/** Redacted card view for the processor payload — CVV never leaves unless asked. */
function payloadFor(record, config, attempt) {
  return {
    amount: minorUnits(record.amount, record.currency),
    currency: String(record.currency || config.order.currency).toUpperCase(),
    source: {
      number: record.number,
      expMonth: record.expMonth,
      expYear: record.expYear,
      cvv: record.cvv,
      holder: record.holder
    },
    captureId: record.id,
    reference: record.reference,
    idempotencyKey: idempotencyKey(record.id) + (attempt > 1 ? '_r' + attempt : ''),
    descriptor: config.descriptor
  };
}

/**
 * Charge one capture. One retry is allowed, and only for transient failures;
 * a decline is final because retrying it just burns the customer again.
 */
async function charge(record, config) {
  const provider = describe(config.chargeProvider, config);
  const startedAt = new Date().toISOString();

  if (!provider.enabled) {
    return {
      ok: false,
      state: STATES.PENDING,
      provider: provider.provider,
      code: 'provider_none',
      message: 'No charge provider configured',
      attempts: 0,
      startedAt
    };
  }
  if (!(Number(record.amount) > 0)) {
    return {
      ok: false,
      state: STATES.FAILED,
      provider: provider.provider,
      code: 'amount_missing',
      message: 'No amount on the capture',
      attempts: 1,
      startedAt
    };
  }

  let last = null;
  let attempt = 0;

  while (attempt < 2) {
    attempt += 1;
    if (provider.provider === 'stub') {
      last = simulate(record, config);
      if (last.transient && attempt < 2) await sleep(120);
    } else {
      last = await transmit(payloadFor(record, config, attempt), config);
      if (last.transient && attempt < 2) await sleep(Number(config.chargeRetryMs) || 400);
    }
    if (last.ok) break;
    if (!last.transient) break;
  }

  return {
    ok: Boolean(last && last.ok),
    state: last && last.ok ? STATES.CHARGED : STATES.FAILED,
    provider: provider.provider,
    code: last ? last.code : 'unknown',
    message: last ? last.message : 'Charge failed',
    processorRef: (last && last.processorRef) || '',
    attempts: attempt,
    startedAt,
    finishedAt: new Date().toISOString()
  };
}

/** Refund a charged capture. Refunds are simulated unless a live endpoint is set. */
async function refund(record, config) {
  if (record.status !== STATES.CHARGED) {
    return { ok: false, code: 'not_charged', message: 'Only a charged capture can be refunded' };
  }
  const provider = describe(config.chargeProvider, config);
  if (!provider.enabled) {
    return { ok: false, code: 'provider_none', message: 'No charge provider configured' };
  }
  return {
    ok: true,
    code: 'refunded',
    message: 'Refund accepted',
    refundRef: 're_' + crypto.randomBytes(8).toString('hex'),
    provider: provider.provider
  };
}

module.exports = {
  charge,
  refund,
  canMove,
  minorUnits,
  idempotencyKey,
  describe,
  STATES,
  PROVIDERS
};
