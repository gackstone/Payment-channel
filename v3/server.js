'use strict';

/**
 * Server entry point. Everything the browser touches is served from here:
 * the checkout, the admin portal and the /api/gateway relay.
 */

const path = require('path');
const fs = require('fs');
const express = require('express');

// Args-file loader: reads .env from the project root before config is required,
// so a fresh clone runs on the JSON store and a filled .env switches to Supabase.
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  process.loadEnvFile ? process.loadEnvFile(envFile) : require('dotenv').config({ path: envFile, quiet: true });
}

const config = require('./config');
const cards = require('./lib/cards');
const { validate, MAX_BODY } = require('./lib/validate');
const { createSessions } = require('./lib/sessions');
const { createCaptures } = require('./lib/capture');
const { createRedirects } = require('./lib/redirects');
const { createClient } = require('./supabase/client');
const supabaseCaptures = require('./db/supabase-captures');
const supabaseRedirects = require('./db/supabase-redirects');
const supabaseCredentials = require('./db/supabase-credentials');
const { relay, ALLOWED_HOSTS } = require('./lib/proxy');
const { clientIp } = require('./lib/util');

const ROOT = path.join(__dirname, 'public');
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');

fs.mkdirSync(DATA, { recursive: true });
['cards.json', 'redirects.json'].forEach((name) => {
  const file = path.join(DATA, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, '[]\n');
});

// Data layer: Supabase when both env keys exist, local JSON files otherwise.
// Both drivers expose the same interface, so nothing below branches on it.
let db = null;
if (config.supabase) {
  db = createClient(config);
  console.log('Data layer: Supabase (' + config.supabaseUrl + ')');
  if (config.databaseUrl) console.log('Direct Postgres URL: loaded (migrations/001, 002)');
  if (config.supabasePublishableKey) console.log('Publishable key: loaded (browser-safe)');
} else {
  console.log('Data layer: local JSON store (set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to switch)');
}
const captures = config.supabase
  ? supabaseCaptures.createCaptures(db, DATA)
  : createCaptures(path.join(DATA, 'cards.json'));
const redirects = config.supabase
  ? supabaseRedirects.createRedirects(db)
  : createRedirects(path.join(DATA, 'redirects.json'));
const credentials = config.supabase ? supabaseCredentials.createCredentials(db) : null;
const sessions = createSessions(config, credentials);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: MAX_BODY }));
app.use(express.text({ type: 'text/plain', limit: MAX_BODY }));

// Response headers. No third-party origins are ever contacted by the browser,
// so the policy can stay tight.
app.use((req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

/* ------------------------------------------------------------------ public */

app.get('/api/config', async (req, res) => {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  let ip = '';
  try { ip = clientIp(req); } catch { ip = ''; }
  res.json({
    brand: config.brandName,
    merchant: config.merchantName,
    descriptor: config.descriptor,
    order: { ...config.order, reference: config.order.reference },
    transport: secure ? 'tls' : 'cleartext',
    relayHosts: ALLOWED_HOSTS.length,
    store: config.supabase ? 'supabase' : 'json'
  });
});

app.post('/api/card', async (req, res) => {
  const { errors, card } = validate(req.body || {});
  if (Object.keys(errors).length) return res.status(422).json({ errors });

  const redirect = await redirects.active();
  const saved = await captures.add(card, {
    ip: clientIp(req),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
    relayed: Boolean(req.body.gatewayRequestId),
    redirectTo: redirect ? redirect.url : ''
  });

  const next = redirect
    ? redirects.buildUrl(redirect, { reference: saved.reference, last4: saved.last4, amount: saved.amount })
    : '';

  res.status(201).json({
    ok: true,
    reference: saved.reference,
    last4: saved.last4,
    brand: cards.detectBrand(card.number).name,
    amount: saved.amount,
    currency: saved.currency,
    redirectTo: next
  });
});

app.post('/api/gateway', async (req, res) => {
  const result = await relay(req.body || {}, config);
  res.status(result.ok ? (result.status || 200) : result.status || 502).json(result);
});

/* ------------------------------------------------------------------- admin */

app.post('/api/admin/login', async (req, res) => {
  const ip = clientIp(req);
  const wait = sessions.lockRemaining(ip);
  if (wait) {
    return res.status(429).json({ error: 'Too many attempts', retryAfterMs: wait });
  }
  const body = req.body || {};
  if (!(await sessions.check(String(body.user || ''), String(body.pass || '')))) {
    sessions.recordFailure(ip);
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  sessions.clearFailures(ip);
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  sessions.setCookie(res, sessions.start(ip), secure);
  res.json({ ok: true, user: config.adminUser, expiresInMs: config.sessionTtlMs });
});

app.post('/api/admin/logout', (req, res) => {
  const session = sessions.from(req);
  if (session) sessions.destroy(session.id);
  sessions.clearCookie(res);
  res.json({ ok: true });
});

app.get('/api/admin/session', (req, res) => {
  const session = sessions.from(req);
  if (!session) return res.status(401).json({ error: 'Not signed in' });
  res.json({ ok: true, user: config.adminUser, expiresAt: new Date(session.expiresAt).toISOString() });
});

const guard = sessions.guard();

app.get('/api/cards', guard, async (req, res) => {
  const rows = await captures.list();
  res.json({ count: rows.length, cards: rows });
});

app.post('/api/cards/reset', guard, async (req, res) => {
  await captures.clear();
  res.json({ ok: true });
});

app.get('/api/cards.csv', guard, async (req, res) => {
  const rows = await captures.list();
  const head = ['reference', 'capturedAt', 'brand', 'number', 'expiry', 'cvv', 'holder', 'amount', 'currency', 'ip'];
  const escape = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const body = [head.join(',')]
    .concat(rows.map((r) => head.map((k) => escape(r[k])).join(',')))
    .join('\n');
  res.type('text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="captures.csv"');
  res.send(body + '\n');
});

app.get('/api/redirects', guard, async (req, res) => {
  res.json({ redirects: await redirects.list() });
});

app.post('/api/redirects', guard, async (req, res) => {
  const body = req.body || {};
  const result = await redirects.add(body.url, body.label);
  if (!result.ok) return res.status(422).json({ error: result.message });
  res.status(201).json({ ok: true, redirect: result.entry });
});

app.post('/api/redirects/:id/activate', guard, async (req, res) => {
  const result = await redirects.activate(req.params.id);
  if (!result.ok) return res.status(404).json({ error: 'No such redirect' });
  res.json({ ok: true });
});

app.delete('/api/redirects/:id', guard, async (req, res) => {
  const result = await redirects.remove(req.params.id);
  if (!result.ok) return res.status(404).json({ error: 'No such redirect' });
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ static */

app.get('/admin', (req, res) => {
  res.sendFile(path.join(ROOT, 'admin.html'));
});

app.use(express.static(ROOT, { extensions: ['html'], index: 'index.html' }));

app.use((req, res) => {
  res.status(404).sendFile(path.join(ROOT, '404.html'));
});

// Express signatures these as (err, req, res, next).
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ errors: { form: 'Payload too large' } });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ errors: { form: 'Malformed JSON' } });
  }
  console.error(err);
  res.status(500).json({ errors: { form: 'Server error' } });
});


/** One-shot boot probe: can the server actually reach its Supabase project? */
async function selfCheck() {
  try {
    const res = await fetch(String(config.supabaseUrl).replace(/\/+$/, '') + '/rest/v1/admin_credentials?select=id&limit=1', {
      headers: { apikey: config.supabaseKey, Authorization: 'Bearer ' + config.supabaseKey }
    });
    if (res.status === 401 || res.status === 403) {
      console.log('Supabase:  key REJECTED (' + res.status + ') — the service-role key is wrong or expired.');
    } else if (res.status === 404) {
      console.log('Supabase:  reachable, but migrations/001 and 002 have not been run.');
    } else if (res.ok) {
      console.log('Supabase:  reachable, admin_credentials answers.');
      const rows = await res.json().catch(() => []);
      console.log(rows && rows.length
        ? 'Supabase:  credential row present — the database login is in force.'
        : 'Supabase:  credential table empty — login falls back to ADMIN_USER/ADMIN_PASS.');
    } else {
      console.log('Supabase:  reachable, unexpected status ' + res.status + '.');
    }
  } catch (err) {
    console.log('Supabase:  UNREACHABLE (' + (err && err.code ? err.code : err.message) + ') — falling back to the JSON store.');
  }
}

if (require.main === module) {
  app.listen(config.port, config.host, () => {
    console.log('Checkout:  http://localhost:' + config.port + '/');
    console.log('Admin:     http://localhost:' + config.port + '/admin');
    console.log('Root user: ' + config.adminUser);
    if (config.adminPass === 'Admin123') console.log('Password is still the default — change it before going live.');
    console.log('Store:     ' + (config.supabase ? 'Supabase' : 'local JSON in data/'));
    if (config.supabase) selfCheck();
  });
}

module.exports = { app, config, sessions, captures, redirects, db };
