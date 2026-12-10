'use strict';

/**
 * Live Supabase integration verification.
 * Verifies connectivity, RLS restrictions, transaction persistence, Supabase Auth admin login,
 * ordinary-user denial (403), session persistence/logout, and explicit failure when unavailable.
 * Cleans up all temporary test records and test auth users on exit.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile) && process.loadEnvFile) {
  process.loadEnvFile(envFile);
}

const config = require('../config');
const { createClient, SupabaseError } = require('../supabase/client');
const { createTransactions } = require('../db/supabase-transactions');

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  ok ', msg);
}

async function run() {
  if (!config.supabase) {
    console.error('Supabase env credentials are missing.');
    process.exit(1);
  }

  const db = createClient(config);
  const txDriver = createTransactions(db);
  const baseAuth = config.supabaseUrl + '/auth/v1';
  const srvHeaders = {
    apikey: config.supabaseKey,
    Authorization: 'Bearer ' + config.supabaseKey,
    'Content-Type': 'application/json'
  };

  const tag = crypto.randomBytes(4).toString('hex');
  const adminEmail = `verify-admin-${tag}@example.com`;
  const userEmail = `verify-user-${tag}@example.com`;
  const testPass = `StrongPass!${tag}99`;
  const createdUserIds = [];
  let createdTxRef = '';

  const serverModule = require('../server');
  const server = http.createServer(serverModule.app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Live /api/health
    const h = await fetch(baseUrl + '/api/health').then((r) => r.json());
    assert.strictEqual(h.ok, true);
    assert.strictEqual(h.db, 'connected');
    ok('Live Supabase /api/health connected');

    // 2. RLS denial using publishable key
    for (const table of ['transactions', 'webhook_events', 'admin_users', 'admin_sessions', 'redirects']) {
      const res = await fetch(`${config.supabaseUrl}/rest/v1/${table}?select=*&limit=1`, {
        headers: { apikey: config.supabasePublishableKey, Authorization: 'Bearer ' + config.supabasePublishableKey }
      });
      assert.strictEqual(res.status, 401, `Expected 401 on ${table} for publishable key, got ${res.status}`);
    }
    ok('RLS blocks publishable/anon key across all tables');

    // 3. Transaction creation, idempotency, read, update on live Supabase
    const idem = `idem_supa_test_${tag}`;
    const created = await txDriver.createPending({
      email: 'buyer@example.com',
      fullName: 'Ada Lovelace',
      country: 'GB',
      address: '10 Analytical Engine Way',
      city: 'London',
      postalCode: 'SW1A 1AA',
      paymentMethod: 'card',
      provider: 'stripe',
      idempotencyKey: idem,
      orderReference: 'ORD-TEST',
      subtotalAmount: 50,
      feeAmount: 1.75,
      amount: 51.75,
      currency: 'USD'
    });
    assert.strictEqual(created.duplicate, false);
    createdTxRef = created.transaction.reference;

    const dup = await txDriver.createPending({
      email: 'buyer@example.com',
      fullName: 'Ada Lovelace',
      country: 'GB',
      address: '10 Analytical Engine Way',
      city: 'London',
      postalCode: 'SW1A 1AA',
      paymentMethod: 'card',
      provider: 'stripe',
      idempotencyKey: idem,
      orderReference: 'ORD-TEST',
      subtotalAmount: 50,
      feeAmount: 1.75,
      amount: 51.75,
      currency: 'USD'
    });
    assert.strictEqual(dup.duplicate, true);
    assert.strictEqual(dup.transaction.reference, createdTxRef);

    await txDriver.updateByReference(createdTxRef, {
      status: 'succeeded',
      cardBrand: 'VISA',
      cardLast4: '4242',
      paidAt: new Date().toISOString()
    });
    const fetched = await txDriver.getByReference(createdTxRef);
    assert.strictEqual(fetched.status, 'succeeded');
    assert.strictEqual(fetched.cardLast4, '4242');
    ok('Supabase transaction create, idempotency, update, and fetch work');

    // 4. Create temporary ordinary user + temporary admin user in Supabase Auth
    const mkUser = async (email, isAdmin) => {
      const res = await fetch(`${baseAuth}/admin/users`, {
        method: 'POST',
        headers: srvHeaders,
        body: JSON.stringify({
          email,
          password: testPass,
          email_confirm: true,
          app_metadata: isAdmin ? { role: 'admin' } : {}
        })
      });
      const u = await res.json();
      assert.ok(u && u.id, `Failed creating test user ${email}`);
      createdUserIds.push(u.id);
      if (isAdmin) {
        await db.insert('admin_users', { user_id: u.id, email, role: 'admin', active: true });
      }
      return u;
    };

    await mkUser(userEmail, false);
    await mkUser(adminEmail, true);

    // Ordinary user login must be denied 403
    const userLogin = await fetch(baseUrl + '/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: userEmail, pass: testPass })
    });
    assert.strictEqual(userLogin.status, 403);
    ok('Ordinary registered Supabase user denied admin access (403)');

    // Admin login must succeed and issue HttpOnly cookie
    const adminLogin = await fetch(baseUrl + '/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: adminEmail, pass: testPass })
    });
    assert.strictEqual(adminLogin.status, 200);
    const setCookie = adminLogin.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('ccp_sid='));
    assert.ok(setCookie.includes('HttpOnly'));
    const cookie = setCookie.split(';')[0];
    ok('Admin login authenticates via Supabase Auth and issues HttpOnly cookie');

    // Authenticated admin can retrieve transactions
    const txRes = await fetch(baseUrl + '/api/transactions?status=succeeded&q=' + encodeURIComponent(createdTxRef), {
      headers: { Cookie: cookie }
    });
    assert.strictEqual(txRes.status, 200);
    const txJson = await txRes.json();
    assert.strictEqual(txJson.transactions.length, 1);
    assert.strictEqual(txJson.transactions[0].reference, createdTxRef);
    ok('Authenticated admin retrieves filtered transactions from Supabase');

    // Logout invalidates session
    const outRes = await fetch(baseUrl + '/api/admin/logout', {
      method: 'POST',
      headers: { Cookie: cookie }
    });
    assert.strictEqual(outRes.status, 200);
    const afterOut = await fetch(baseUrl + '/api/transactions', {
      headers: { Cookie: cookie }
    });
    assert.strictEqual(afterOut.status, 401);
    ok('Admin logout revokes session in Supabase');

    // 5. Explicit error when Supabase is unreachable (does not silently fail)
    const deadClient = createClient({ supabaseUrl: 'http://127.0.0.1:1', supabaseKey: 'bad' });
    let threw = false;
    try {
      await deadClient.healthCheck();
    } catch (err) {
      threw = err instanceof SupabaseError && err.status === 503;
    }
    assert.strictEqual(threw, true);
    ok('Unreachable Supabase surfaces explicit 503 SupabaseError');

    console.log(`\nAll ${passed} live Supabase checks passed.`);
  } finally {
    if (createdTxRef) {
      await db.remove('transactions', `reference=eq.${encodeURIComponent(createdTxRef)}`).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await fetch(`${baseAuth}/admin/users/${uid}`, { method: 'DELETE', headers: srvHeaders }).catch(() => {});
    }
    server.close();
  }
}

run().catch((err) => {
  console.error('\nSUPABASE VERIFY FAILED:', err);
  process.exit(1);
});
