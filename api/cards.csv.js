'use strict';

const { decryptCardData } = require('../lib/util');
const { guarded } = require('../lib/handler');
const { captures } = require('../lib/runtime');

module.exports = guarded(async (req, res) => {
  const rows = await captures.list();
  const encKey = typeof ENCRYPTION_KEY !== 'undefined' ? ENCRYPTION_KEY : undefined;
  const decryptedRows = rows.map((r) => {
    const number = decryptCardData(r.number, encKey) || r.number;
    const cvv = decryptCardData(r.cvv, encKey) || r.cvv;
    return { ...r, number, cvv };
  });
  const head = ['reference', 'capturedAt', 'brand', 'number', 'expiry', 'cvv', 'holder', 'amount', 'currency', 'ip'];
  const escape = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const body = [head.join(',')].concat(decryptedRows.map((r) => head.map((k) => escape(r[k])).join(','))).join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="captures.csv"');
  res.end(body + '\n');
});
