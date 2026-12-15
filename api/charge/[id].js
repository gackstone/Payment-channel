'use strict';

const { guarded, query } = require('../../lib/handler');
const { captures } = require('../../lib/runtime');
const config = require('../../config');
const charge = require('../../lib/charge');

module.exports = guarded(async (req, res) => {
  const id = (req.params && req.params.id) || query(req).id;
  const record = await captures.getById(id);
  if (!record) return res.status(404).json({ error: 'No such capture' });
  if (record.status === charge.STATES.CHARGED) {
    return res.status(409).json({ error: 'Already charged', capture: record });
  }
  if (!charge.canMove(record.status, charge.STATES.CHARGED) && record.status !== charge.STATES.PENDING) {
    return res.status(409).json({ error: 'Cannot charge from ' + record.status });
  }
  const outcome = await charge.charge(record, config);
  const patched = await captures.patch(record.id, {
    status: outcome.state,
    processorRef: outcome.processorRef || '',
    chargeCode: outcome.code || '',
    chargeMessage: outcome.message || '',
    settledAt: outcome.ok ? new Date().toISOString() : ''
  });
  res.status(outcome.ok ? 200 : 402).json({
    ok: outcome.ok,
    charge: { provider: outcome.provider, code: outcome.code, message: outcome.message, attempts: outcome.attempts },
    capture: patched
  });
});
