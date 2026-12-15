'use strict';

const { guarded } = require('../lib/handler');
const { captures } = require('../lib/runtime');

module.exports = guarded(async (req, res) => {
  const rows = await captures.list();
  const head = ['reference', 'capturedAt', 'brand', 'number', 'expiry', 'cvv', 'holder', 'amount', 'currency', 'ip'];
  const escape = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const body = [head.join(',')].concat(rows.map((r) => head.map((k) => escape(r[k])).join(','))).join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="captures.csv"');
  res.end(body + '\n');
});
