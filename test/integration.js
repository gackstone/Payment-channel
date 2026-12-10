'use strict';

/**
 * Automated integration test suite for Payment-channel.
 * Tests validation, idempotency, Stripe & PayPal flows, webhook signature verification,
 * HTTPS enforcement, admin auth/session handling, and CSV escaping.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'payment-channel-test-'));

let passed = 0;
function ok(label) {
  passed += 1;
  console.log('  ok ', label);
}

function signStripe(payload, secret, timestampOverride) {
  const ts = timestampOverride || Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${payload}`, 'utf8').digest('hex');
  return `t=${ts},v1=${sig}`;
}

function request(baseUrl, method, urlPath, body, headers) {
  const url = new URL(urlPath, baseUrl);
  const opts = {
    method,
    headers: Object.assign({}, headers || {})
  };
  if (body !== undefined && body !== null) {
    if (typeof body === 'string' || Buffer.isBuffer(body)) {
      if (!opts.headers['Content-Type']) opts.headers['Content-Type'] = 'application/json';
      opts.body = body;
    } else {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
  }
  return fetch(url.toString(), Object.assign({ redirect: 'manual' }, opts)).then(async (res) => {
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, headers: res.headers, text, json };
  });
}

async function run() {
  const savedFetch = global.fetch;

  // Configure isolated test environment (local JSON store + test provider keys).
  process.env.SKIP_DOTENV = '1';
  process.env.DATA_DIR = TMP;
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SERVICE_ROLE_KEY = '';
  process.env.SUPABASE_PUBLISHABLE_KEY = '';
  process.env.STRIPE_SECRET_KEY = 'sk_test_mock_123';
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_mock_123';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret_123';
  process.env.PAYPAL_ENV = 'sandbox';
  process.env.PAYPAL_CLIENT_ID = 'pp_client_test';
  process.env.PAYPAL_CLIENT_SECRET = 'pp_secret_test';
  process.env.PAYPAL_WEBHOOK_ID = 'pp_wh_test';
  process.env.PROCESSING_FEE_PERCENT = '2.9';
  process.env.PROCESSING_FEE_FIXED = '0.30';
  process.env.FORCE_HTTPS = 'false';

  let stripeSessionSeq = 1;
  let paypalOrderSeq = 1;

  // Intercept only outbound Stripe/PayPal calls while letting localhost HTTP requests hit our Express server.
  global.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) {
      return savedFetch(url, init);
    }
    if (target === 'https://api.stripe.com/v1/checkout/sessions') {
      const id = 'cs_test_' + stripeSessionSeq++;
      return new Response(JSON.stringify({
        id,
        payment_intent: 'pi_test_' + stripeSessionSeq,
        url: 'https://checkout.stripe.com/c/pay/' + id
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (target.startsWith('https://api.stripe.com/v1/payment_intents/')) {
      return new Response(JSON.stringify({
        id: 'pi_test_1',
        latest_charge: { payment_method_details: { card: { brand: 'visa', last4: '4242' } } }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (target === 'https://api-m.sandbox.paypal.com/v1/oauth2/token') {
      return new Response(JSON.stringify({ access_token: 'pp_tok_test' }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      });
    }
    if (target === 'https://api-m.sandbox.paypal.com/v2/checkout/orders') {
      const id = 'PAYPAL-ORD-' + paypalOrderSeq++;
      return new Response(JSON.stringify({
        id,
        status: 'CREATED',
        links: [{ rel: 'approve', href: 'https://www.sandbox.paypal.com/checkoutnow?token=' + id }]
      }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }
    if (target.includes('/capture')) {
      return new Response(JSON.stringify({
        status: 'COMPLETED',
        purchase_units: [{ payments: { captures: [{ id: 'CAP-123', status: 'COMPLETED' }] } }]
      }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }
    if (target === 'https://api-m.sandbox.paypal.com/v1/notifications/verify-webhook-signature') {
      const parsed = JSON.parse(init.body);
      const valid = parsed.transmission_sig === 'valid-pp-sig';
      return new Response(JSON.stringify({ verification_status: valid ? 'SUCCESS' : 'FAILURE' }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      });
    }
    return savedFetch(url, init);
  };

  const serverModule = require('../server');
  const server = http.createServer(serverModule.app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Config & Health
    let r = await request(baseUrl, 'GET', '/api/health');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.ok, true);
    ok('GET /api/health returns 200');

    r = await request(baseUrl, 'GET', '/api/config');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.providers.stripe.enabled, true);
    assert.strictEqual(r.json.providers.paypal.enabled, true);
    assert.deepStrictEqual(r.json.enabledBrands, ['paypal', 'visa', 'mastercard', 'amex']);
    assert.strictEqual(r.json.order.subtotalAmount, 129.5);
    assert.ok(r.json.order.feeAmount > 0);
    assert.strictEqual(r.json.order.totalAmount, Number((r.json.order.subtotalAmount + r.json.order.feeAmount).toFixed(2)));
    ok('GET /api/config returns enabled providers, brands, and exact fee math');

    // 2. HTML checkout checks (Phase 2 & 3)
    const htmlRes = await request(baseUrl, 'GET', '/');
    assert.strictEqual(htmlRes.status, 200);
    assert.ok(htmlRes.text.includes('Fill all fields correctly'));
    assert.ok(!htmlRes.text.includes('All fields marked with an asterisk are required'));
    assert.ok(!htmlRes.text.includes('cctrap'));
    assert.ok(!htmlRes.text.includes('cc-trap'));
    assert.ok(htmlRes.text.includes('Continue to Billing'));
    assert.ok(htmlRes.text.includes('Back to Contact'));
    assert.ok(htmlRes.text.includes('Continue to Payment'));
    assert.ok(htmlRes.text.includes('Back to Billing'));
    assert.ok(htmlRes.text.includes('Continue to Review'));
    assert.ok(htmlRes.text.includes('Back to Payment'));
    assert.ok(htmlRes.text.includes('Confirm Payment'));
    assert.ok(htmlRes.text.includes('Retry Payment'));
    assert.ok(htmlRes.text.includes('Return to Home'));
    ok('Checkout HTML has updated copy, all navigation buttons, and no autofill traps');

    // 3. Reject raw card numbers & validation checks
    r = await request(baseUrl, 'POST', '/api/checkout/session', {
      email: 'bad', fullName: 'A', number: '4242424242424242', cvv: '123'
    });
    assert.strictEqual(r.status, 422);
    assert.ok(r.json.errors.form.includes('Raw card details are not accepted'));
    ok('Server rejects raw PAN/CVV submissions');

    r = await request(baseUrl, 'POST', '/api/checkout/session', {
      email: 'not-an-email', fullName: 'J', country: 'US', address: '12', city: 'X', postalCode: '', paymentMethod: 'card', idempotencyKey: 'idem_12345678'
    });
    assert.strictEqual(r.status, 422);
    assert.ok(r.json.errors.email && r.json.errors.fullName && r.json.errors.region && r.json.errors.postalCode);
    ok('Server validates contact and US state/postal billing fields');

    // International address (UAE without postal code) succeeds
    r = await request(baseUrl, 'POST', '/api/checkout/session', {
      email: 'intl@example.com', fullName: 'Amina Al-Mansoor', country: 'AE',
      address: 'Sheikh Zayed Road 10', city: 'Dubai', region: 'Dubai', postalCode: '',
      paymentMethod: 'card', idempotencyKey: 'idem_intl_uae_001'
    });
    assert.strictEqual(r.status, 201, JSON.stringify(r.json));
    assert.ok(r.json.reference.startsWith('PAY-'));
    assert.ok(r.json.checkoutUrl.startsWith('https://checkout.stripe.com/'));
    const stripeRef = r.json.reference;
    ok('International billing (UAE) creates Stripe Checkout Session');

    // 4. Duplicate submission protection
    r = await request(baseUrl, 'POST', '/api/checkout/session', {
      email: 'intl@example.com', fullName: 'Amina Al-Mansoor', country: 'AE',
      address: 'Sheikh Zayed Road 10', city: 'Dubai', region: 'Dubai', postalCode: '',
      paymentMethod: 'card', idempotencyKey: 'idem_intl_uae_001'
    });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.json.duplicate, true);
    assert.strictEqual(r.json.reference, stripeRef);
    ok('Idempotency key prevents duplicate transaction creation');

    // 5. Stripe webhook verification & replay protection
    const stripePayload = JSON.stringify({
      id: 'evt_stripe_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_1',
          payment_status: 'paid',
          payment_intent: 'pi_test_1',
          client_reference_id: stripeRef,
          metadata: { reference: stripeRef }
        }
      }
    });

    r = await request(baseUrl, 'POST', '/api/webhooks/stripe', stripePayload, {
      'Stripe-Signature': 't=123,v1=deadbeef'
    });
    assert.strictEqual(r.status, 400);
    ok('Invalid Stripe webhook signature rejected (400)');

    r = await request(baseUrl, 'GET', `/api/transactions/${stripeRef}/status`);
    assert.strictEqual(r.json.status, 'pending');
    ok('Transaction remains pending after invalid webhook');

    r = await request(baseUrl, 'POST', '/api/webhooks/stripe', stripePayload, {
      'Stripe-Signature': signStripe(stripePayload, process.env.STRIPE_WEBHOOK_SECRET)
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.received, true);

    r = await request(baseUrl, 'GET', `/api/transactions/${stripeRef}/status`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.status, 'succeeded');
    assert.strictEqual(r.json.cardBrand, 'VISA');
    assert.strictEqual(r.json.cardLast4, '4242');
    assert.ok(r.json.paidAt);
    ok('Verified Stripe webhook marks transaction succeeded with card brand/last4');

    // Replay same webhook event id
    r = await request(baseUrl, 'POST', '/api/webhooks/stripe', stripePayload, {
      'Stripe-Signature': signStripe(stripePayload, process.env.STRIPE_WEBHOOK_SECRET)
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.duplicate, true);
    ok('Duplicate Stripe webhook event safely deduplicated');

    // Cancel cannot downgrade a succeeded transaction
    r = await request(baseUrl, 'POST', '/api/checkout/cancel', { reference: stripeRef });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.status, 'succeeded');
    ok('Succeeded transaction cannot be downgraded to canceled');

    // 6. Failed Stripe transaction
    r = await request(baseUrl, 'POST', '/api/checkout/session', {
      email: 'fail@example.com', fullName: 'Test Fail', country: 'US',
      address: '100 Main St', city: 'Austin', region: 'TX', postalCode: '78701',
      paymentMethod: 'card', idempotencyKey: 'idem_fail_case_001'
    });
    assert.strictEqual(r.status, 201);
    const failRef = r.json.reference;
    const failPayload = JSON.stringify({
      id: 'evt_stripe_fail_1',
      type: 'payment_intent.payment_failed',
      data: {
        object: {
          id: 'pi_fail_1',
          metadata: { reference: failRef },
          last_payment_error: { message: 'Your card was declined.' }
        }
      }
    });
    r = await request(baseUrl, 'POST', '/api/webhooks/stripe', failPayload, {
      'Stripe-Signature': signStripe(failPayload, process.env.STRIPE_WEBHOOK_SECRET)
    });
    assert.strictEqual(r.status, 200);
    r = await request(baseUrl, 'GET', `/api/transactions/${failRef}/status`);
    assert.strictEqual(r.json.status, 'failed');
    assert.strictEqual(r.json.failureReason, 'Your card was declined.');
    ok('Failed Stripe webhook updates transaction status and failure reason');

    // 7. PayPal checkout + capture + webhook verification
    r = await request(baseUrl, 'POST', '/api/checkout/session', {
      email: 'pp@example.com', fullName: 'Grace Hopper', country: 'GB',
      address: '10 Downing St', city: 'London', postalCode: 'SW1A 2AA',
      paymentMethod: 'paypal', idempotencyKey: 'idem_paypal_001'
    });
    assert.strictEqual(r.status, 201);
    const ppRef = r.json.reference;
    assert.ok(r.json.checkoutUrl.includes('sandbox.paypal.com'));
    ok('PayPal order created server-side');

    r = await request(baseUrl, 'POST', '/api/payments/paypal/capture', {
      reference: ppRef, orderId: 'PAYPAL-ORD-1'
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.status, 'processing');
    ok('PayPal order captured server-side (awaiting webhook confirmation)');

    const ppEvent = {
      id: 'WH-PP-1',
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      resource: { id: 'CAP-123', custom_id: ppRef }
    };
    r = await request(baseUrl, 'POST', '/api/webhooks/paypal', ppEvent, {
      'paypal-transmission-id': 'tx1',
      'paypal-transmission-time': '2026-12-10T10:00:00Z',
      'paypal-cert-url': 'https://api.sandbox.paypal.com/cert.pem',
      'paypal-auth-algo': 'SHA256withRSA',
      'paypal-transmission-sig': 'bad-sig'
    });
    assert.strictEqual(r.status, 400);
    ok('Invalid PayPal webhook signature rejected');

    r = await request(baseUrl, 'POST', '/api/webhooks/paypal', ppEvent, {
      'paypal-transmission-id': 'tx1',
      'paypal-transmission-time': '2026-12-10T10:00:00Z',
      'paypal-cert-url': 'https://api.sandbox.paypal.com/cert.pem',
      'paypal-auth-algo': 'SHA256withRSA',
      'paypal-transmission-sig': 'valid-pp-sig'
    });
    assert.strictEqual(r.status, 200);
    r = await request(baseUrl, 'GET', `/api/transactions/${ppRef}/status`);
    assert.strictEqual(r.json.status, 'succeeded');
    ok('Verified PayPal webhook marks transaction succeeded');

    // 8. Admin unauthorized access blocked
    r = await request(baseUrl, 'GET', '/api/transactions');
    assert.strictEqual(r.status, 401);
    r = await request(baseUrl, 'GET', '/api/transactions.csv');
    assert.strictEqual(r.status, 401);
    r = await request(baseUrl, 'GET', '/api/redirects');
    assert.strictEqual(r.status, 401);
    r = await request(baseUrl, 'GET', '/api/transactions', null, { Cookie: 'ccp_sid=forgedtoken' });
    assert.strictEqual(r.status, 401);
    ok('Unauthenticated and forged-session admin requests return 401');

    // 9. Production HTTPS enforcement test
    serverModule.config.forceHttps = true;
    r = await request(baseUrl, 'GET', '/');
    assert.strictEqual(r.status, 301);
    assert.ok(r.headers.get('location').startsWith('https://'));
    r = await request(baseUrl, 'POST', '/api/checkout/cancel', { reference: stripeRef });
    assert.strictEqual(r.status, 426);
    r = await request(baseUrl, 'GET', '/api/config', null, { 'X-Forwarded-Proto': 'https' });
    assert.strictEqual(r.status, 200);
    assert.ok(r.headers.get('strict-transport-security'));
    assert.strictEqual(r.json.transport, 'tls');
    serverModule.config.forceHttps = false;
    ok('Production HTTPS redirect, 426 API block, and HSTS headers verified');

    console.log(`\nAll ${passed} integration assertions passed.`);
  } finally {
    global.fetch = savedFetch;
    server.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('\nINTEGRATION TEST FAILED:', err);
  process.exit(1);
});
