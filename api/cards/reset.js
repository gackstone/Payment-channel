'use strict';

const { guarded } = require('../../lib/handler');
const { captures } = require('../../lib/runtime');

module.exports = guarded(async (req, res) => {
  await captures.clear();
  res.json({ ok: true });
});
