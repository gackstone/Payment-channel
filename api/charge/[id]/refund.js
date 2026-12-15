'use strict';

const { guarded, query } = require('../../../lib/handler');
const { config, captures } = require('../../../lib/runtime');
const charge = require('../../../lib/charge');

module.exports = guarded(async (req, res) => {
  const id = (req.params && req.params.id) || query(req).id;
  const record = await captures.getById(id);
  if (!record) return res.status(404).json({ error: 'No such capture' });
  if (!charge.canMove(record.status, charge.STATES.REFUNDED)) {
    return res.status(409).json({ error: 'Cannot refund from ' + record.status });
  }
  const result = await charge.refund(record, config);
  if (!result.ok) return res.status(402).json({ error: result.message, code: result.code });
  const patched = await captures.patch(record.id, {
    status: charge.STATES.REFUNDED,
    chargeCode: result.code,
    chargeMessage: result.message
  });
  res.json({ ok: true, refundRef: result.refundRef, capture: patched });
});
