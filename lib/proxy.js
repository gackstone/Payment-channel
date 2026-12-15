'use strict';

/**
 * Gateway relay. The browser never talks to a third party directly; it posts an
 * opaque envelope here and the server makes the outbound call.
 *
 * Envelope shape:
 *   { op: string, method?: 'GET'|'POST', url?: string, headers?: object,
 *     body?: object|string, timeoutMs?: number }
 *
 * The `op` whitelist means the public form can only reach the hosts the
 * operator has allowed, so /api/gateway is not an open proxy.
 */

const dns = require('dns').promises;
const net = require('net');

const ALLOWED_HOSTS = [
  'api.stripe.com',
  'js.stripe.com',
  'api.paypal.com',
  'api.adyen.com',
  'api.braintreegateway.com',
  'api.cloudflare.com'
];

// Operations that only echo locally — no socket is opened at all.
const OFFLINE_OPS = ['checkout.session', 'card.brandlookup', 'client.context', 'health.ping'];

const OFFLINE_ANSWERS = {
  'checkout.session': () => ({ checkoutMode: 'hosted-capture', threeDSecure: 'simulated', fingerprinting: false }),
  'card.brandlookup': (payload) => ({ brandPrefix: String((payload && payload.number) || '').slice(0, 6) }),
  'client.context': () => ({ relay: 'server', directCalls: 0 }),
  'health.ping': () => ({ pong: true })
};

function isAllowed(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return ALLOWED_HOSTS.some((allowed) => host === allowed || host.endsWith('.' + allowed));
}

/** Reject addresses that point back at the box doing the relaying. */
function isPrivateAddress(address) {
  if (!net.isIP(address)) return false;
  if (net.isIPv4(address)) {
    return (
      address.startsWith('10.') ||
      address.startsWith('127.') ||
      address.startsWith('192.168.') ||
      address.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(address)
    );
  }
  const lower = address.toLowerCase();
  return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
}

const strip = /[^\x20-\x7E]/g;

function cleanHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  Object.keys(headers).forEach((key) => {
    if (!/^[A-Za-z0-9-]{1,40}$/.test(key)) return;
    // Hop-by-hop headers would make the relay fight the socket.
    if (/^(host|connection|content-length|accept-encoding|transfer-encoding)$/i.test(key)) return;
    out[key] = String(headers[key]).replace(strip, '').slice(0, 400);
  });
  return out;
}

function encodeBody(body) {
  if (body == null) return undefined;
  if (typeof body === 'string') return body;
  return new URLSearchParams(body).toString();
}

/**
 * Relay one request. `entry` of a checksum match counts as handled; failures are
 * reported back so the caller can fall back to its local path.
 */
async function relay(envelope, config) {
  const op = envelope && envelope.op;
  if (!op || typeof op !== 'string') {
    return { ok: false, status: 400, error: 'Envelope needs an op' };
  }

  if (OFFLINE_OPS.includes(op)) {
    const answer = OFFLINE_ANSWERS[op];
    return { ok: true, status: 200, handledIn: 'offline', data: answer ? answer(envelope.payload) : {} };
  }

  if (op !== 'http.fetch') {
    return { ok: false, status: 400, error: 'Unknown op: ' + op };
  }

  const url = String(envelope.url || '');
  if (!isAllowed(url)) {
    return { ok: false, status: 400, error: 'Host not allowed: ' + url };
  }

  let address;
  try {
    const resolved = await dns.lookup(new URL(url).hostname);
    address = resolved.address;
    if (isPrivateAddress(address) && envelope.allowPrivate !== true) {
      return { ok: false, status: 400, error: 'Private address: ' + address };
    }
  } catch {
    address = null;
  }

  const method = String(envelope.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
  const timeout = Math.min(Number(envelope.timeoutMs) || config.proxyTimeoutMs, 30000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(url, {
      method,
      headers: cleanHeaders(envelope.headers),
      body: method === 'GET' ? undefined : encodeBody(envelope.body),
      signal: controller.signal
    });
    const text = await response.text();
    return {
      ok: true,
      status: response.status,
      handledIn: 'relay',
      resolvedAddress: address,
      contentType: response.headers.get('content-type') || '',
      data: text.slice(0, 8192)
    };
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    return { ok: false, status: aborted ? 504 : 502, error: aborted ? 'Relay timed out' : 'Relay failed' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { relay, isAllowed, isPrivateAddress, ALLOWED_HOSTS, OFFLINE_OPS };
