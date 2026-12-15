'use strict';

const { decryptCardData } = require('../../lib/util');
const { guarded } = require('../../lib/handler');
const { captures } = require('../../lib/runtime');

module.exports = guarded(async (req, res) => {
  const rows = await captures.list();
  const encKey = typeof ENCRYPTION_KEY !== 'undefined' ? ENCRYPTION_KEY : undefined;
  const cards = rows.map((r) => {
    const number = decryptCardData(r.number, encKey) || r.number;
    const cvv = decryptCardData(r.cvv, encKey) || r.cvv;
    return { ...r, number, cvv };
  });
  res.json({ count: cards.length, cards });
});
