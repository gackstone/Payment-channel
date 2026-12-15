'use strict';

const { guarded } = require('../../lib/handler');
const { captures } = require('../../lib/runtime');

module.exports = guarded(async (req, res) => {
  const rows = await captures.list();
  res.json({ count: rows.length, cards: rows });
});
