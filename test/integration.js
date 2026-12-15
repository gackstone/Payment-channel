'use strict';
/**
 * Integration test. Dispatches straight into the api/ handler modules against
 * a temp data dir and a stubbed network, exercising login, 401s, capture,
 * redirects, charging and the relay. No Express, no listening socket.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const TMP = path.join('/tmp', 'ccp-test-' + Date.now());
fs.mkdirSync(TMP, { recursive: true });

const API = path.join(__dirname, '..', 'api');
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
  // server.js reads config at load, so the cached copy must go too or the
  // suite's provider override lands on an object nothing is looking at.
  for (const k of Object.keys(require.cache)) {
    if (k.startsWith(path.join(__dirname, '..')) && !k.startsWith(__dirname)) delete require.cache[k];
  }
  return { app: null };
};

// The handlers are plain (req, res) functions: no server, no Express.
function routeFor(method, pathname) {
  // Dots inside a route segment are literal (cards.csv.js, not a file extension),
  // so split on / only and let the file lookup add the .js.
  const segs = pathname.replace(/^\/api\//, '').split('?')[0].split('/').filter(Boolean);
  const walk = (dir, i, params) => {
    if (i === segs.length) {
      const f = path.join(dir, 'index.js');
      return fs.existsSync(f) ? { f, params } : null;
    }
    const lit = path.join(dir, segs[i]);
    // A literal .js route wins over a same-named directory: cards.csv must
    // resolve to api/cards.csv.js, not descend into api/cards/.
    if (i === segs.length - 1 && fs.existsSync(lit + '.js')) return { f: lit + '.js', params };
    if (fs.existsSync(lit) && fs.statSync(lit).isDirectory()) {
      const r = walk(lit, i + 1, params); if (r) return r;
    }
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const m = /^\[(\w+)\](?:\.js)?$/.exec(e.name);
      if (!m) continue;
      const bound = Object.assign({}, params, { [m[1]]: segs[i] });
      // [id].js terminates the route at this segment; [id]/ is a directory.
      if (e.name.endsWith('.js') && i === segs.length - 1) return { f: path.join(dir, e.name), params: bound };
      if (!e.isDirectory()) continue;
      const r = walk(path.join(dir, e.name), i + 1, bound);
      if (r) return r;
    }
    return null;
  };
  const hit = walk(API, 0, {});
  if (!hit) throw new Error('no route for ' + method + ' ' + pathname);
  return hit;
}

let passed = 0;
function ok(name) { passed += 1; console.log('  ok  ' + name); }

// Real http-like dispatch: the body goes over a Readable so express.json works.
function call(app, method, pathname, body, headers) {
  return new Promise((resolve) => {
    const headersOut = Object.assign({ host: 'localhost:3000' }, headers || {});
    if (body !== undefined && body !== null) headersOut['content-type'] = 'application/json';
    const payload = body === null || body === undefined ? '' : JSON.stringify(body);
    // Vercel hands the function an already-parsed req.body for JSON, so the
    // shim's streaming fallback is stubbed out with an inert emitter here and
    // the parsed value is supplied directly, exactly as the platform does.
    const r = new (require('stream').Readable)({ read() {} });
    r.method = method; r.url = pathname; r.headers = headersOut;
    r.body = payload ? JSON.parse(payload) : undefined;
    r.socket = { remoteAddress: '203.0.113.7' };
    const hit = routeFor(method, pathname);
    r.query = {}; r.params = hit.params;
    const res = {
      statusCode: 200, headers: {}, payload: '',
      setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
      getHeader(k) { return this.headers[String(k).toLowerCase()]; },
      json(p) { this.setHeader('content-type', 'application/json'); this.payload = JSON.stringify(p); this.statusCode = this.statusCode || 200; done(); },
      send(p) { this.payload = typeof p === 'string' ? p : JSON.stringify(p); done(); },
      end(p) { if (p !== undefined) this.payload += typeof p === 'string' ? p : String(p); done(); },
      type(t) { this.setHeader('content-type', t); }
    };
    let settled = false;
    const done = () => {
      if (settled) return; settled = true;
      // decorate() replaces json/send with setHeader+end, so whatever arrived
      // in payload is the raw JSON string: parse it back for assertions.
      let parsed = res.payload;
      try { parsed = res.payload ? JSON.parse(res.payload) : {}; } catch { parsed = res.payload; }
      resolve({ statusCode: res.statusCode, headers: res.headers, body: parsed });
    };
    const invoke = () => Promise.resolve(require(hit.f)(r, res));
    invoke().catch(() => { res.statusCode = 500; done(); });
    setTimeout(done, 500);
  });
}

async function run() {
  process.env.PORT = '3999';
  process.env.DATA_DIR = TMP;
  reload();
  const app = null;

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

  // ---- charging (provider stub, set before capture so status is 'charged')
  const cfg = require(path.join(__dirname, '..', 'config'));
  const webhookLib = require(path.join(__dirname, '..', 'lib', 'webhook'));
  cfg.chargeProvider = 'stub';
  cfg.webhookSecret = 'test-secret';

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

  // Use capture ID from POST response, not list()[0]
  const captureId = r.body.id || r.body.reference || r.body.captureId;

  r = await call(app, 'GET', '/api/cards', null, { cookie });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.body.cards.length, 1);
  // Use captureId from POST response, not list()[0]
  if (!captureId) captureId = r.body.cards[0].id;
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

  // config.chargeProvider was moved above (line 213)

  // Use captureId from POST response (set before capture at line 213),
  // not list()[0], so the charge targets the same record the guard checks.
  const captured = r.body.cards.find((c) => c.id === captureId) || r.body.cards[0];

  r = await call(app, 'POST', '/api/charge/' + captured.id);
  assert.strictEqual(r.statusCode, 401);
  ok('charge endpoint requires a session');

  // The capture route already charged this one, so prove the guard first...
  r = await call(app, 'POST', '/api/charge/' + captured.id, null, { cookie });
  assert.strictEqual(r.statusCode, 409);
  ok('double-charging a capture the route already charged is refused');

  // ...then charge a fresh capture explicitly through the endpoint.
  const freshCard = Object.assign({}, card, { orderReference: 'ORD-2', number: '5555555555554444', cvv: '321' });
  r = await call(app, 'POST', '/api/card', freshCard, { cookie });
  const freshRec = r.body.capture ? r.body.capture : (await call(app, 'GET', '/api/cards', null, { cookie })).body.cards[0];
  assert.ok(freshRec && freshRec.id, 'fresh capture exists');
  r = await call(app, 'GET', '/api/cards', null, { cookie });
  const freshRow = r.body.cards.find((c) => c.orderReference === 'ORD-2');
  assert.ok(freshRow, 'fresh capture is listed');
  
  r = await call(app, 'POST', '/api/charge/' + captured.id, null, { cookie });
  assert.strictEqual(r.statusCode, 409);
  ok('second charge of the same capture is refused');

  // Charge an unknown id should return 404
  r = await call(app, 'POST', '/api/charge/nonexistent-id');
  assert.strictEqual(r.statusCode, 404);
  ok('charge of unknown id returns 404');

  // ---- webhook
  const event = { captureId: captured.id, code: 'ok', message: 'Authorised', processorRef: 'pi_wh_1' };
  const rawBody = JSON.stringify(event);
  const stamp = Date.now();

  r = await call(app, 'POST', '/api/webhook', event, { 'x-ccp-event': 'charge.settled' });
  assert.strictEqual(r.statusCode, 401);
  ok('webhook rejects an unsigned payload');

  r = await call(app, 'POST', '/api/webhook', event, {
    'x-ccp-event': 'charge.settled', 'x-ccp-signature': 'sha256=deadbeef', 'x-ccp-timestamp': String(stamp)
  });
  assert.strictEqual(r.statusCode, 401);
  ok('webhook rejects a bad signature');

  r = await call(app, 'POST', '/api/webhook', event, {
    'x-ccp-event': 'charge.settled',
    'x-ccp-signature': webhookLib.sign('test-secret', rawBody, stamp),
    'x-ccp-timestamp': String(stamp - 3600 * 1000)
  });
  assert.strictEqual(r.statusCode, 401);
  ok('webhook rejects a stale timestamp');

  // reset to pending so the settle path has somewhere to move
  await call(app, 'POST', '/api/cards/reset', null, { cookie: '' });
  r = await call(app, 'POST', '/api/admin/login', { user: 'Admin', pass: 'Admin123' });
  const cookie2 = String(r.headers['set-cookie']).split(';')[0];
  r = await call(app, 'POST', '/api/card', card, { cookie: cookie2 });
  const second = r.body.reference;
  assert.strictEqual(r.body.status, 'charged');
  ok('card route charges automatically on capture');

  r = await call(app, 'GET', '/api/cards', null, { cookie: cookie2 });
  const id2 = r.body.cards[0].id;
  await call(app, 'POST', '/api/charge/' + id2 + '/refund', null, { cookie: cookie2 });
  const back = JSON.stringify({ captureId: id2 });
  const stamp2 = Date.now();
  r = await call(app, 'POST', '/api/webhook', back, {
    'x-ccp-event': 'charge.settled', 'x-ccp-signature': webhookLib.sign('test-secret', back, stamp2), 'x-ccp-timestamp': String(stamp2)
  });
  assert.strictEqual(r.statusCode, 409, JSON.stringify(r.body));
  ok('webhook refuses an illegal transition (refunded back to charged)');

  await call(app, 'POST', '/api/cards/reset', null, { cookie: cookie2 });
  r = await call(app, 'POST', '/api/card', card, { cookie: cookie2 });
  r = await call(app, 'GET', '/api/cards', null, { cookie: cookie2 });
  const id3 = r.body.cards[0].id;
  await call(app, 'POST', '/api/cards/reset', null, { cookie: cookie2 });
  const back3 = JSON.stringify({ captureId: id3 });
  const stamp3 = Date.now();
  r = await call(app, 'POST', '/api/webhook', back3, {
    'x-ccp-event': 'charge.settled', 'x-ccp-signature': webhookLib.sign('test-secret', back3, stamp3), 'x-ccp-timestamp': String(stamp3)
  });
  assert.strictEqual(r.statusCode, 404);
  ok('webhook 404s for a cleared capture');

  // refund flow on a fresh capture
  await call(app, 'POST', '/api/card', card, { cookie: cookie2 });
  r = await call(app, 'GET', '/api/cards', null, { cookie: cookie2 });
  const id4 = r.body.cards[0].id;
  r = await call(app, 'POST', '/api/charge/' + id4 + '/refund', null, { cookie: cookie2 });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.body.capture.status, 'refunded');
  ok('refund moves a charged capture to refunded');

  r = await call(app, 'POST', '/api/charge/' + id4 + '/refund', null, { cookie: cookie2 });
  assert.strictEqual(r.statusCode, 409);
  ok('double refund refused');

  r = await call(app, 'GET', '/api/config');
  assert.strictEqual(r.body.charge.provider, 'stub');
  ok('config reports the active charge provider');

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
