'use strict';

const { guarded, query } = require('../../../lib/handler');
const { redirects } = require('../../../lib/runtime');

module.exports = guarded(async (req, res) => {
  const result = await redirects.activate((req.params && req.params.id) || query(req).id);
  if (!result.ok) return res.status(404).json({ error: 'No such redirect' });
  res.json({ ok: true });
});
