'use strict';

const { guarded } = require('../../lib/handler');
const { redirects } = require('../../lib/runtime');

async function list(req, res) {
  res.json({ redirects: await redirects.list() });
}

async function add(req, res) {
  const body = req.body || {};
  const result = await redirects.add(body.url, body.label);
  if (!result.ok) return res.status(422).json({ error: result.message });
  res.status(201).json({ ok: true, redirect: result.entry });
}

module.exports = guarded(async (req, res) => (
  req.method === 'POST' ? add(req, res) : list(req, res)
));
