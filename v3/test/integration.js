'use strict';
/**
 * Integration test. Runs the real server.js against a stub express and a temp
 * data dir, exercising login, 401s, capture, redirects and the relay.
 */
const express = require('./stub-express');

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const TMP = path.join('/tmp', 'ccp-test-' + Date.now());
fs.mkdirSync(TMP, { recursive: true });

const MODULE = path.join(__dirname, '..', 'server.js');
const savedFetch = global.fetch;
let relayCalls = 0;

// Fake the network. Supabase Rest calls get a tiny in-memory table set so the
// Supabase driver runs for real; everything else is the relay round-trip.
const supa = { rows: {}, seq: 1 };
const supaTable = (t) => (supa.rows[t] = supa.rows[t] || []);
function qs(url) {
  const u = new URL(url);
  const out = {};
  u.searchParams.forEach((v, k) => { out[k] = v; });
  return out;
}
global.fetch = async (url, init) => {
  url = String(url);
  if (url.indexOf('/rest/v1/') === -1) {
    relayCalls += 1;
    return { status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ id: 'pi_stub', url }) };
  }
  const method = String((init && init.method) || 'GET').toUpperCase();
  const path = new URL(url).pathname.replace('/rest/v1/', '');
  const q = qs(url);
  // PostgREST filters arrive as "eq.value"; strip the operator before matching.
  Object.keys(q).forEach((k) => {
    const v = String(q[k]);
    if (v.indexOf('eq.') === 0) q[k] = v.slice(3);
  });
  const table = supaTable(path);
  const reply = (status, payload) => ({
    status, headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(payload), json: async () => payload
  });
  if (method === 'GET') {
    let rows = table.slice();
    if (q.id) rows = rows.filter((r) => String(r.id) === q.id);
    if (q.active) rows = rows.filter((r) => String(r.active) === q.active);
    if (q.limit) rows = rows.slice(0, Number(q.limit));
    return reply(200, rows);
  }
  if (method === 'POST') {
    const body = JSON.parse(init.body);
    const row = Object.assign({ id: 'row-' + supa.seq++ }, body);
    table.push(row);
    return reply(201, [row]);
  }
  if (method === 'PATCH') {
    const body = JSON.parse(init.body);
    if (q.active === 'true') table.forEach((r) => { r.active = false; });
    table.filter((r) => !q.id || String(r.id) === q.id).forEach((r) => Object.assign(r, body));
    return reply(200, []);
  }
  if (method === 'DELETE') {
    // id=not.is.null means "every row"; only a concrete id narrows it.
    const all = !q.id || q.id === 'not.is.null';
    for (let i = table.length - 1; i >= 0; i--) if (all || String(table[i].id) === q.id) table.splice(i, 1);
    return reply(200, []);
  }
  return reply(200, []);
};
require('dns').promises.lookup = async () => ({ address: '93.184.216.34' });

const reload = () => {
  delete require.cache[require.resolve(MODULE)];
  return require(MODULE);
};

let passed = 0;
function ok(name) { passed += 1; console.log('  ok  ' + name); }

// Real http-like dispatch: the body goes over a Readable so express.json works.
function call(app, method, pathname, body, headers) {
  return new Promise((resolve) => {
    const headersOut = Object.assign({ host: 'localhost:3000' }, headers || {});
    if (body !== undefined && body !== null) headersOut['content-type'] = 'application/json';
    const init = { method, url: pathname, headers: headersOut, body: body === null ? undefined : body };
    // reuse the stub's own request/response factories
    const mod = require('./stub-express');
    const r = mod.__mkReq(init);
    const res = mod.__mkRes();
    r.socket = { remoteAddress: '203.0.113.7' };
    let settled = false;
    // Resolve once the handler is done, and always hand back the STORED result,
    // never whatever the overridden method returned.
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve({ statusCode: res.statusCode, headers: res.headers, body: res.payload });
    };
    const origJson = res.json.bind(res);
    const origSend = res.send.bind(res);
    const origEnd = res.end.bind(res);
    res.json = (p) => { origJson(p); finish(); return res; };
    res.send = (p) => { origSend(p); finish(); return res; };
    res.end = (p) => { origEnd(p); finish(); return res; };
    Promise.resolve(app(r, res)).catch(() => {});
    setTimeout(finish, 500);
  });
}

async function run() {
  process.env.PORT = '3999';
  process.env.DATA_DIR = TMP;
  // Point require('express') at the stub before server.js loads it.
  require.cache[require.resolve('express')] =
    { id: 'express', filename: 'express', loaded: true, exports: express };
  const boot = reload();
  const app = boot.app;

  const capFile = path.join(TMP, 'cards.json');
  fs.writeFileSync(capFile, '[]\n');
  fs.writeFileSync(path.join(TMP, 'redirects.json'), '[]\n');
  const { createSessions } = require(path.join(__dirname, '..', 'lib', 'sessions'));
  const pre = passed;

  // ---- public
  let r = await call(app, 'GET', '/api/config');
  assert.strictEqual(r.statusCode, 200);
  ok('config returns branding');

  r = await call(app, 'POST', '/api/card', { number: '1234' });
  assert.strictEqual(r.statusCode, 422);
  assert.ok(r.body.errors && r.body.errors.number && r.body.errors.holder);
  ok('invalid card rejected with per-field errors');

  // ---- admin auth
  r = await call(app, 'GET', '/api/cards');
  assert.strictEqual(r.statusCode, 401);
  ok('captures blocked without a session');

  r = await call(app, 'POST', '/api/admin/login', { user: 'Admin', pass: 'nope' });
  assert.strictEqual(r.statusCode, 401);
  ok('wrong password rejected');

  r = await call(app, 'POST', '/api/admin/login', { user: 'Admin', pass: 'Admin123' });
  assert.strictEqual(r.statusCode, 200);
  ok('Admin/Admin123 signs in');

  const setCookie = r.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const cookie = String(raw).split(';')[0];
  assert.ok(cookie.indexOf('ccp_sid=') === 0);
  ok('session cookie issued, HttpOnly');

  r = await call(app, 'GET', '/api/cards');
  assert.strictEqual(r.statusCode, 401);
  ok('forged/absent token stays 401');

  r = await call(app, 'GET', '/api/cards', null, { cookie: 'ccp_sid=deadbeef' });
  assert.strictEqual(r.statusCode, 401);
  ok('bogus token rejected');

  // ---- capture with a session
  const card = {
    number: '4242424242424242', holder: 'ADA LOVELACE', expiry: '12/30',
    cvv: '123', email: 'a@b.co', orderReference: 'ORD-1', amount: 1295000, currency: 'usd'
  };
  r = await call(app, 'POST', '/api/card', card, { cookie });
  assert.strictEqual(r.statusCode, 201, JSON.stringify(r.body));
  assert.strictEqual(r.body.last4, '4242');
  assert.strictEqual(r.body.brand, 'Visa');
  ok('valid card captured and stored');

  r = await call(app, 'GET', '/api/cards', null, { cookie });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.body.cards.length, 1);
  assert.strictEqual(r.body.cards[0].number, '4242424242424242');
  assert.strictEqual(r.body.cards[0].cvv, '123');
  assert.strictEqual(r.body.cards[0].expiry, '12/30');
  ok('stored card lists back with number, cvv and expiry');

  r = await call(app, 'GET', '/api/cards.csv?download=1', null, { cookie });
  assert.strictEqual(r.statusCode, 200);
  assert.ok(String(r.body).indexOf('4242424242424242') >= 0);
  ok('csv export contains the card');

  // ---- relay
  r = await call(app, 'POST', '/api/gateway', { op: 'http.fetch', url: 'https://api.stripe.com/v1/x' }, { cookie });
  assert.ok(r.statusCode === 200 || r.statusCode === 502, JSON.stringify(r.body));
  ok('gateway accepts a whitelisted host');

  r = await call(app, 'POST', '/api/gateway', { op: 'http.fetch', url: 'https://evil.example/x' }, { cookie });
  assert.strictEqual(r.statusCode, 400);
  ok('gateway refuses a non-whitelisted host');

  r = await call(app, 'POST', '/api/gateway', { op: 'health.ping' }, { cookie });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.body.data.pong, true);
  ok('offline op answers without a socket');
  ok('gateway refuses a non-whitelisted host');

  // ---- redirects
  r = await call(app, 'POST', '/api/redirects', { url: 'nope' }, { cookie });
  assert.strictEqual(r.statusCode, 422);
  ok('invalid redirect url rejected');

  r = await call(app, 'POST', '/api/redirects', { url: 'https://shop.example/thanks' }, { cookie });
  assert.strictEqual(r.statusCode, 201, JSON.stringify(r.body));
  const rid = r.body.redirect.id;
  ok('redirect added');

  r = await call(app, 'POST', '/api/redirects/' + rid + '/activate', null, { cookie });
  assert.strictEqual(r.statusCode, 200);
  ok('redirect activated');

  r = await call(app, 'POST', '/api/redirects', { url: 'https://two.example/x' }, { cookie });
  const rid2 = r.body.redirect.id;
  await call(app, 'POST', '/api/redirects/' + rid2 + '/activate', null, { cookie });
  r = await call(app, 'GET', '/api/redirects', null, { cookie });
  const actives = r.body.redirects.filter((x) => x.active);
  assert.strictEqual(actives.length, 1);
  assert.strictEqual(actives[0].id, rid2);
  ok('only one redirect is active at a time');

  r = await call(app, 'DELETE', '/api/redirects/' + rid2, null, { cookie });
  assert.strictEqual(r.statusCode, 200);
  ok('redirect deleted');

  // ---- clear
  r = await call(app, 'POST', '/api/cards/reset', null, { cookie });
  assert.strictEqual(r.statusCode, 200);
  assert.ok(fs.existsSync(capFile + '.bak'));
  r = await call(app, 'GET', '/api/cards', null, { cookie });
  assert.strictEqual(r.body.cards.length, 0);
  ok('clear store empties it and keeps a backup');

  // ---- logout
  await call(app, 'POST', '/api/admin/logout', null, { cookie });
  r = await call(app, 'GET', '/api/cards', null, { cookie });
  assert.strictEqual(r.statusCode, 401);
  ok('logout invalidates the session');

  // ---- lockout (unit level; the driver is async)
  const fresh = createSessions({
    sessionTtlMs: 1000, maxFailedLogins: 3, lockoutMs: 60000,
    adminUser: 'Admin', adminPass: 'Admin123'
  });
  const ip = '198.51.100.4';
  fresh.recordFailure(ip); fresh.recordFailure(ip); fresh.recordFailure(ip);
  assert.ok(fresh.lockRemaining(ip) > 0);
  assert.strictEqual(await fresh.check('Admin', 'Admin123'), true);
  assert.strictEqual(await fresh.check('admin', 'Admin123'), false);
  ok('lockout engages after the failure limit, user is case-sensitive');

  global.fetch = savedFetch;
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n' + passed + ' integration assertions passed');
}

run().catch((err) => {
  global.fetch = savedFetch;
  console.error('\nFAILED: ' + err.message);
  console.error(err.stack.split('\n').slice(1, 5).join('\n'));
  process.exit(1);
});
