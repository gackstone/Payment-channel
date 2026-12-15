'use strict';

const { route } = require('../lib/handler');
const { captures } = require('../lib/runtime');
const config = require('../config');
const { validate } = require('../lib/validate');
const { storedIp } = require('../lib/util');
const cards = require('../lib/cards');
const charge = require('../lib/charge');

module.exports = route(async (req, res) => {
  const idempotencyKey = req.headers['idempotency-key'];
  const incoming = Object.assign({}, req.body || {});
  // There is no summary panel, so an omitted amount falls back to the configured
  // order amount rather than charging zero.
  if (!(Number(incoming.amount) > 0)) {
    incoming.amount = config.order.amount;
    incoming.currency = String(incoming.currency || config.order.currency).toUpperCase();
  }
  const { errors, card } = validate(incoming);
  if (Object.keys(errors).length) return res.status(422).json({ errors });

  // Idempotency: if a key was provided, check for an existing capture.
  if (idempotencyKey) {
    const existing = await captures.findByIdempotencyKey(idempotencyKey);
    if (existing) {
      return res.status(200).json({
        ok: true,
        reference: existing.reference,
        last4: existing.last4,
        brand: cards.detectBrand(existing.number).name,
        amount: existing.amount,
        currency: existing.currency,
        status: existing.status,
        charge: { provider: existing.provider || '', code: existing.chargeCode || '', message: existing.chargeMessage || '', attempts: existing.attempts || 0 }
      });
    }
  }

  const redirect = await redirects.active();
  const saved = await captures.add(card, {
    ip: storedIp(req, config),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
    relayed: Boolean(incoming.gatewayRequestId),
    redirectTo: redirect ? redirect.url : ''
  });

  // Always attempt the charge. One retry is allowed inside lib/charge for
  // transient failures; the capture id is the idempotency key.
  const outcome = await charge.charge(saved, config);
  const patched = outcome.provider === 'none'
    ? saved
    : await captures.patch(saved.id, {
        status: outcome.state,
        processorRef: outcome.processorRef || '',
        chargeCode: outcome.code || '',
        chargeMessage: outcome.message || '',
        settledAt: outcome.ok ? new Date().toISOString() : ''
      });

  // Store the idempotency key for future collision detection.
  if (idempotencyKey) {
    await captures.patch(saved.id, { idempotencyKey });
  }

  // A successful charge is what sends the customer on; a decline stays put.
  const trip = outcome.ok && patched
    ? (redirect ? redirects.buildUrl(redirect, { reference: patched.reference, last4: patched.last4, amount: patched.amount }) : '')
    : '';

  res.status(201).json({
    ok: true,
    reference: saved.reference,
    last4: saved.last4,
    brand: cards.detectBrand(card.number).name,
    amount: patched ? patched.amount : saved.amount,
    currency: patched ? patched.currency : saved.currency,
    status: outcome.state,
    charge: {
      provider: outcome.provider,
      code: outcome.code,
      message: outcome.message,
      attempts: outcome.attempts
    },
    redirectTo: trip
  });
});
