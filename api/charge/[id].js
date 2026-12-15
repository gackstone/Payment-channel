'use strict';

const { decryptCardData } = require('../../lib/util');
const { guarded, query } = require('../../lib/handler');
const { captures } = require('../../lib/runtime');
const config = require('../../config');
const charge = require('../../lib/charge');
const { logChargeAttempt } = require('../../lib/log');

module.exports = guarded(async (req, res) => {
  const idempotencyKey = req.headers['idempotency-key'];
  const id = (req.params && req.params.id) || query(req).id;
  const record = await captures.getById(id);
  if (!record) return res.status(404).json({ error: 'No such capture' });
  if (record.status === charge.STATES.CHARGED) {
    return res.status(409).json({ error: 'Already charged', capture: record });
  }
  if (!charge.canMove(record.status, charge.STATES.CHARGED) && record.status !== charge.STATES.PENDING) {
    return res.status(409).json({ error: 'Cannot charge from ' + record.status });
  }
  // Idempotency: if a key was provided and a capture is already charged for
  // this id, return 409 instead of double-charging.
  if (idempotencyKey) {
    const existing = await captures.findByIdempotencyKey(idempotencyKey);
    if (existing && existing.status === charge.STATES.CHARGED) {
      return res.status(409).json({ error: 'Idempotency key already used to charge this capture' });
    }
  }
  const outcome = await charge.charge(record, config);
  // Log the charge attempt
  await logChargeAttempt(record.id, outcome.provider, outcome.state, outcome.processorRef || '');
  const patched = await captures.patch(record.id, {
    status: outcome.state,
    processorRef: outcome.processorRef || '',
    chargeCode: outcome.code || '',
    chargeMessage: outcome.message || '',
    settledAt: outcome.ok ? new Date().toISOString() : ''
  });
  // Store the idempotency key for future collision detection.
  if (idempotencyKey) {
    await captures.patch(record.id, { idempotencyKey });
  }
  // Decrypt PAN and CVV for the response
  const encKey = typeof ENCRYPTION_KEY !== 'undefined' ? ENCRYPTION_KEY : undefined;
  const decrypted = decryptCardData ? {
    number: decryptCardData(patched.number, encKey) || patched.number,
    cvv: decryptCardData(patched.cvv, encKey) || patched.cvv,
    ...patched
  } : patched;
  res.status(outcome.ok ? 200 : 402).json({
    ok: outcome.ok,
    charge: { provider: outcome.provider, code: outcome.code, message: outcome.message, attempts: outcome.attempts },
    capture: decrypted
  });
});
