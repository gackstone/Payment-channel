'use strict';

const { route } = require('../lib/handler');
const { config, captures, redirects } = require('../lib/runtime');
const { MAX_BODY } = require('../lib/validate');
const webhook = require('../lib/webhook');

// Settlement callback. Public: the signature is the credential. The raw bytes
// are read directly so verification always runs over the exact signed payload.
async function readRaw(req) {
  if (typeof req.body === 'string') return req.body;
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > MAX_BODY) { req.destroy(); resolve(raw); }
    });
    req.on('end', () => resolve(raw));
    req.on('error', () => resolve(raw));
  });
}

module.exports = route(async (req, res) => {
  const raw = await readRaw(req);
  const verdict = webhook.verify(req.headers || {}, raw, config);
  if (!verdict.ok) return res.status(verdict.status).json({ error: verdict.error });
  const body = webhook.parse(raw);
  if (!body) return res.status(422).json({ error: 'Body is not JSON' });
  const result = await webhook.apply(req.headers['x-ccp-event'], body, captures, redirects);
  res.status(result.ok ? 200 : result.status || 422).json(result);
});
