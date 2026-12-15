'use strict';

/**
 * Webhook settlement.
 *
 * The browser is never trusted to report its own success. The processor signs
 * the raw body with HMAC-SHA256 over the shared webhook secret; we verify in
 * constant time, then move the capture's state idempotently.
 *
 * Delivery contract:
 *   POST /api/webhook
 *   headers: x-ccp-event, x-ccp-signature: sha256=<hex>
 *   body:    { captureId | reference, code?, message?, processorRef? }
 */

const crypto = require('crypto');
const { safeEquals } = require('./util');
const charge = require('./charge');

const EVENTS = ['charge.settled', 'charge.failed', 'charge.refunded'];
const MAX_SKEW_MS = 5 * 60 * 1000;

function sign(secret, raw, timestamp) {
  return 'sha256=' + crypto.createHmac('sha256', String(secret)).update(String(timestamp) + '.' + String(raw)).digest('hex');
}

/** Verify signature and timestamp skew. Returns a refusal or {ok:true}. */
function verify(headers, raw, config) {
  const secret = String(config.webhookSecret || '');
  if (!secret) return { ok: false, status: 503, error: 'Webhook secret not configured' };

  const signature = String((headers && headers['x-ccp-signature']) || '');
  if (!signature) return { ok: false, status: 401, error: 'Missing signature' };

  const stamp = Number((headers && headers['x-ccp-timestamp']) || 0);
  if (!stamp) return { ok: false, status: 401, error: 'Missing timestamp' };
  if (Math.abs(Date.now() - stamp) > MAX_SKEW_MS) {
    return { ok: false, status: 401, error: 'Timestamp outside tolerance' };
  }

  const expected = sign(secret, raw, stamp);
  if (!safeEquals(expected, signature)) return { ok: false, status: 401, error: 'Bad signature' };
  return { ok: true };
}

function parse(raw) {
  try {
    const body = JSON.parse(raw);
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}

/**
 * Apply one verified event. Idempotent: a replayed event that cannot move the
 * state is reported as a no-op rather than an error, so the processor's retries
 * are cheap and safe.
 */
async function apply(event, body, captures, redirects) {
  const eventName = String(event || '');
  if (!EVENTS.includes(eventName)) {
    return { ok: false, status: 422, error: 'Unknown event: ' + eventName };
  }

  const captureId = String(body.captureId || '');
  const reference = String(body.reference || '');
  if (!captureId && !reference) {
    return { ok: false, status: 422, error: 'Event needs captureId or reference' };
  }

  const record = captureId
    ? await captures.getById(captureId)
    : await captures.getByReference(reference);
  if (!record) return { ok: false, status: 404, error: 'No such capture' };

  const target = eventName === 'charge.settled'
    ? charge.STATES.CHARGED
    : eventName === 'charge.failed'
      ? charge.STATES.FAILED
      : charge.STATES.REFUNDED;

  if (record.status === target) {
    return { ok: true, duplicate: true, capture: record, target };
  }
  if (!charge.canMove(record.status, target)) {
    return { ok: false, status: 409, error: 'Cannot move ' + record.status + ' to ' + target };
  }

  const patch = {
    status: target,
    processorRef: String(body.processorRef || record.processorRef || ''),
    chargeCode: String(body.code || record.chargeCode || ''),
    chargeMessage: String(body.message || record.chargeMessage || '')
  };
  const saved = await captures.patch(record.id, patch);

  // Only a fresh settle dispatches to the operator's destination.
  let redirectTo = '';
  if (target === charge.STATES.CHARGED && !record.settledAt) {
    patch.settledAt = new Date().toISOString();
    await captures.patch(record.id, { settledAt: patch.settledAt });
    const active = await redirects.active();
    if (active) {
      redirectTo = redirects.buildUrl(active, {
        reference: saved.reference,
        last4: saved.last4,
        amount: saved.amount
      });
    }
  }

  return { ok: true, duplicate: false, capture: saved, target, redirectTo };
}

module.exports = { verify, sign, apply, parse, EVENTS };
