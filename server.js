'use strict';

/**
 * Payment-channel server entry point.
 * Serves the 4-stage checkout, admin portal, payment session endpoints,
 * and authenticated provider webhooks.
 */

const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const express = require('express');

if (process.env.SKIP_DOTENV !== '1') {
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile) && process.loadEnvFile) {
    process.loadEnvFile(envFile);
  }
}

const config = require('./config');
const { validateCheckout, MAX_BODY } = require('./lib/validate');
const { createSessions } = require('./lib/sessions');
const { createTransactions } = require('./lib/transactions');
const { createRedirects } = require('./lib/redirects');
const { createClient, SupabaseError } = require('./supabase/client');
const supabaseTransactions = require('./db/supabase-transactions');
const supabaseRedirects = require('./db/supabase-redirects');
const supabaseAdmin = require('./db/supabase-admin');
const payments = require('./lib/payments');
const { clientIp } = require('./lib/util');

const ROOT = path.join(__dirname, 'public');
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');

if (!config.supabase) {
  fs.mkdirSync(DATA, { recursive: true });
  ['transactions.json', 'webhook_events.json', 'redirects.json', 'admin_sessions.json'].forEach((name) => {
    const file = path.join(DATA, name);
    if (!fs.existsSync(file)) fs.writeFileSync(file, '[]\n');
  });
}

let db = null;
if (config.supabase) {
  db = createClient(config);
  console.log('Data layer: Supabase (' + config.supabaseUrl + ')');
} else {
  console.log('Data layer: local JSON store (set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for Supabase)');
}

const transactions = config.supabase
  ? supabaseTransactions.createTransactions(db)
  : createTransactions(DATA);

const redirects = config.supabase
  ? supabaseRedirects.createRedirects(db)
  : createRedirects(path.join(DATA, 'redirects.json'));

const adminStore = config.supabase ? supabaseAdmin.createAdminStore(db) : null;
const sessions = createSessions(config, adminStore, DATA);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

function isSecureRequest(req) {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function resolveOrigin(req) {
  if (config.appUrl) return config.appUrl;
  const proto = isSecureRequest(req) ? 'https' : 'http';
  const host = String(req.headers.host || ('localhost:' + config.port)).replace(/[^A-Za-z0-9.:_-]/g, '');
  return `${proto}://${host}`;
}

function asyncHandler(fn) {
  return function wrapped(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// Enforce HTTPS in production & apply security headers (no mixed content).
app.use((req, res, next) => {
  const secure = isSecureRequest(req);

  if (config.forceHttps && !secure && req.path !== '/api/health') {
    const host = String(req.headers.host || '').replace(/[^A-Za-z0-9.:_-]/g, '');
    if ((req.method === 'GET' || req.method === 'HEAD') && host) {
      return res.redirect(301, `https://${host}${req.originalUrl}`);
    }
    return res.status(426).json({ error: 'HTTPS is required in production' });
  }

  const cspDirectives = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self' https://checkout.stripe.com https://www.paypal.com https://www.sandbox.paypal.com"
  ];
  if (secure || config.forceHttps) {
    cspDirectives.push('upgrade-insecure-requests');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  res.setHeader('Content-Security-Policy', cspDirectives.join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

/* ----------------------------------------------------- provider webhooks */
// Registered before express.json() so signature verification receives exact raw bytes.

app.post('/api/webhooks/stripe', express.raw({ type: 'application/json', limit: '256kb' }), asyncHandler(async (req, res) => {
  if (!config.stripe.enabled) {
    return res.status(503).json({ error: 'Stripe webhook is not configured' });
  }
  const sig = req.headers['stripe-signature'];
  const check = payments.verifyStripeSignature(req.body, sig, config.stripe.webhookSecret);
  if (!check.ok) {
    return res.status(400).json({ error: check.error });
  }

  let event;
  try {
    event = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body));
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }

  if (!event || !event.id || !event.type || !event.data || !event.data.object) {
    return res.status(400).json({ error: 'Malformed Stripe event' });
  }

  const obj = event.data.object;
  const metaRef = (obj.metadata && obj.metadata.reference) || obj.client_reference_id || '';
  let tx = metaRef ? await transactions.getByReference(metaRef) : null;
  if (!tx && obj.id && event.type.startsWith('checkout.session.')) {
    tx = await transactions.getByProviderSession(obj.id);
  }
  if (!tx && (obj.payment_intent || obj.id)) {
    tx = await transactions.getByProviderReference(obj.payment_intent || obj.id);
  }

  const dedupe = await transactions.recordWebhookEvent({
    provider: 'stripe',
    eventId: event.id,
    eventType: event.type,
    transactionReference: tx ? tx.reference : metaRef
  });
  if (dedupe.alreadyProcessed) {
    return res.json({ received: true, duplicate: true });
  }

  if (!tx) {
    return res.json({ received: true, ignored: 'unknown_transaction' });
  }

  const now = new Date().toISOString();
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const isPaid = obj.payment_status === 'paid' || event.type === 'checkout.session.async_payment_succeeded';
    const paymentIntentId = obj.payment_intent || tx.providerReference || '';
    const cardDetails = isPaid && paymentIntentId
      ? await payments.fetchStripeCardDetails(paymentIntentId, config)
      : {};
    await transactions.updateByReference(tx.reference, {
      status: isPaid ? 'succeeded' : 'processing',
      providerReference: paymentIntentId,
      cardBrand: cardDetails.cardBrand || tx.cardBrand,
      cardLast4: cardDetails.cardLast4 || tx.cardLast4,
      failureReason: '',
      paidAt: isPaid ? now : tx.paidAt
    });
  } else if (event.type === 'checkout.session.async_payment_failed') {
    await transactions.updateByReference(tx.reference, {
      status: 'failed',
      providerReference: obj.payment_intent || tx.providerReference,
      failureReason: 'Async card payment failed'
    });
  } else if (event.type === 'checkout.session.expired') {
    if (tx.status === 'pending' || tx.status === 'processing') {
      await transactions.updateByReference(tx.reference, {
        status: 'canceled',
        failureReason: 'Checkout session expired'
      });
    }
  } else if (event.type === 'payment_intent.succeeded') {
    const cardDetails = await payments.fetchStripeCardDetails(obj.id, config);
    await transactions.updateByReference(tx.reference, {
      status: 'succeeded',
      providerReference: obj.id,
      cardBrand: cardDetails.cardBrand || tx.cardBrand,
      cardLast4: cardDetails.cardLast4 || tx.cardLast4,
      failureReason: '',
      paidAt: now
    });
  } else if (event.type === 'payment_intent.payment_failed') {
    const msg = (obj.last_payment_error && obj.last_payment_error.message) || 'Card payment failed';
    await transactions.updateByReference(tx.reference, {
      status: 'failed',
      providerReference: obj.id,
      failureReason: String(msg).slice(0, 240)
    });
  } else if (event.type === 'charge.refunded') {
    await transactions.updateByReference(tx.reference, {
      status: 'refunded'
    });
  }

  return res.json({ received: true });
}));

app.post('/api/webhooks/paypal', express.raw({ type: 'application/json', limit: '256kb' }), asyncHandler(async (req, res) => {
  if (!config.paypal.enabled) {
    return res.status(503).json({ error: 'PayPal webhook is not configured' });
  }
  let event;
  try {
    event = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body));
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }

  const check = await payments.verifyPayPalWebhook({
    headers: req.headers,
    parsedEvent: event,
    config
  });
  if (!check.ok) {
    return res.status(400).json({ error: check.error });
  }

  if (!event || !event.id || !event.event_type || !event.resource) {
    return res.status(400).json({ error: 'Malformed PayPal event' });
  }

  const resObj = event.resource;
  const orderId = (resObj.supplementary_data && resObj.supplementary_data.related_ids && resObj.supplementary_data.related_ids.order_id) || '';
  const customRef = resObj.custom_id || '';
  let tx = customRef ? await transactions.getByReference(customRef) : null;
  if (!tx && orderId) tx = await transactions.getByProviderSession(orderId);
  if (!tx && resObj.id) tx = await transactions.getByProviderReference(resObj.id);

  const dedupe = await transactions.recordWebhookEvent({
    provider: 'paypal',
    eventId: event.id,
    eventType: event.event_type,
    transactionReference: tx ? tx.reference : customRef
  });
  if (dedupe.alreadyProcessed) {
    return res.json({ received: true, duplicate: true });
  }

  if (!tx) {
    return res.json({ received: true, ignored: 'unknown_transaction' });
  }

  const now = new Date().toISOString();
  if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
    await transactions.updateByReference(tx.reference, {
      status: 'succeeded',
      providerReference: resObj.id || tx.providerReference,
      failureReason: '',
      paidAt: now
    });
  } else if (event.event_type === 'PAYMENT.CAPTURE.DENIED' || event.event_type === 'PAYMENT.CAPTURE.DECLINED') {
    await transactions.updateByReference(tx.reference, {
      status: 'failed',
      providerReference: resObj.id || tx.providerReference,
      failureReason: String((resObj.status_details && resObj.status_details.reason) || 'PayPal capture declined').slice(0, 240)
    });
  } else if (event.event_type === 'PAYMENT.CAPTURE.REFUNDED') {
    await transactions.updateByReference(tx.reference, { status: 'refunded' });
  }

  return res.json({ received: true });
}));

app.use(express.json({ limit: MAX_BODY }));

/* ------------------------------------------------------------------ public */

app.get('/api/health', asyncHandler(async (req, res) => {
  if (!config.supabase) {
    return res.json({ ok: true, store: 'json', db: 'local' });
  }
  try {
    await db.healthCheck();
    return res.json({ ok: true, store: 'supabase', db: 'connected' });
  } catch (err) {
    return res.status(503).json({
      ok: false,
      store: 'supabase',
      db: 'unavailable',
      error: err.message
    });
  }
}));

app.get('/api/config', (req, res) => {
  const secure = isSecureRequest(req);
  const pricing = payments.computeAmounts(config);
  res.json({
    brand: config.brandName,
    merchant: config.merchantName,
    descriptor: config.descriptor,
    order: {
      reference: config.order.reference,
      description: config.order.description,
      subtotalAmount: pricing.subtotalAmount,
      feeAmount: pricing.feeAmount,
      totalAmount: pricing.totalAmount,
      currency: pricing.currency
    },
    transport: secure ? 'tls' : 'cleartext',
    httpsRequired: config.forceHttps,
    providers: {
      stripe: { enabled: config.stripe.enabled },
      paypal: { enabled: config.paypal.enabled, env: config.paypal.env }
    },
    enabledBrands: config.enabledBrands,
    store: config.supabase ? 'supabase' : 'json'
  });
});

app.post('/api/checkout/session', asyncHandler(async (req, res) => {
  const { errors, data } = validateCheckout(req.body || {}, config);
  if (Object.keys(errors).length) {
    return res.status(422).json({ errors });
  }

  const pricing = payments.computeAmounts(config);
  const redirect = await redirects.active();
  const origin = resolveOrigin(req);

  const { duplicate, transaction } = await transactions.createPending({
    ...data,
    orderReference: config.order.reference,
    subtotalAmount: pricing.subtotalAmount,
    feeAmount: pricing.feeAmount,
    amount: pricing.totalAmount,
    currency: pricing.currency,
    redirectTo: redirect ? redirect.url : '',
    ip: clientIp(req),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 200)
  });

  if (duplicate && transaction.status === 'succeeded') {
    return res.status(409).json({
      error: 'This checkout submission has already been completed.',
      reference: transaction.reference,
      status: transaction.status
    });
  }

  let session;
  try {
    session = data.provider === 'paypal'
      ? await payments.createPayPalOrder({ transaction, config, origin })
      : await payments.createStripeCheckoutSession({ transaction, config, origin });
  } catch (err) {
    await transactions.updateByReference(transaction.reference, {
      status: 'failed',
      failureReason: String(err.message || 'Provider session creation failed').slice(0, 240)
    });
    return res.status(err.status || 502).json({
      error: err.message || 'Could not initialize hosted payment session',
      reference: transaction.reference
    });
  }

  await transactions.attachProviderSession(transaction.id, {
    providerSessionId: session.providerSessionId,
    providerReference: session.providerReference || undefined,
    status: 'pending'
  });

  return res.status(201).json({
    ok: true,
    duplicate,
    reference: transaction.reference,
    orderReference: transaction.orderReference,
    provider: transaction.provider,
    paymentMethod: transaction.paymentMethod,
    subtotalAmount: transaction.subtotalAmount,
    feeAmount: transaction.feeAmount,
    amount: transaction.amount,
    currency: transaction.currency,
    status: transaction.status,
    checkoutUrl: session.checkoutUrl
  });
}));

app.post('/api/checkout/cancel', asyncHandler(async (req, res) => {
  const reference = String((req.body && req.body.reference) || '').trim();
  if (!reference) return res.status(400).json({ error: 'Missing transaction reference' });

  const tx = await transactions.getByReference(reference);
  if (!tx) return res.status(404).json({ error: 'Transaction not found' });

  if (tx.status === 'pending') {
    const updated = await transactions.updateByReference(reference, {
      status: 'canceled',
      failureReason: 'Payment was canceled before completion'
    });
    return res.json({ ok: true, status: updated.status, reference: updated.reference });
  }

  return res.json({ ok: true, status: tx.status, reference: tx.reference });
}));

app.post('/api/payments/paypal/capture', asyncHandler(async (req, res) => {
  if (!config.paypal.enabled) {
    return res.status(503).json({ error: 'PayPal is not configured' });
  }
  const reference = String((req.body && req.body.reference) || '').trim();
  const orderId = String((req.body && req.body.orderId) || '').trim();
  if (!reference || !orderId) {
    return res.status(400).json({ error: 'Reference and orderId are required' });
  }

  const tx = await transactions.getByReference(reference);
  if (!tx || tx.provider !== 'paypal' || tx.providerSessionId !== orderId) {
    return res.status(404).json({ error: 'Matching PayPal transaction not found' });
  }

  if (tx.status === 'succeeded') {
    return res.json({ ok: true, status: tx.status, reference: tx.reference });
  }

  try {
    const captured = await payments.capturePayPalOrder({ orderId, config });
    const nextStatus = captured.captureStatus === 'DECLINED' || captured.captureStatus === 'FAILED'
      ? 'failed'
      : 'processing';
    await transactions.updateByReference(tx.reference, {
      status: nextStatus,
      providerReference: captured.captureId || tx.providerReference,
      failureReason: nextStatus === 'failed' ? 'PayPal capture was declined' : ''
    });
    return res.json({ ok: true, status: nextStatus, reference: tx.reference });
  } catch (err) {
    await transactions.updateByReference(tx.reference, {
      status: 'failed',
      failureReason: String(err.message || 'PayPal capture failed').slice(0, 240)
    });
    return res.status(err.status || 502).json({ error: err.message || 'PayPal capture failed' });
  }
}));

app.get('/api/transactions/:reference/status', asyncHandler(async (req, res) => {
  const reference = String(req.params.reference || '').trim();
  const tx = await transactions.getByReference(reference);
  if (!tx) {
    return res.status(404).json({ error: 'Transaction not found' });
  }

  let redirectUrl = '';
  if (tx.status === 'succeeded' && tx.redirectTo) {
    try {
      redirectUrl = redirects.buildUrl({ url: tx.redirectTo }, {
        reference: tx.reference,
        last4: tx.cardLast4 || '',
        amount: tx.amount
      });
    } catch {
      redirectUrl = '';
    }
  }

  return res.json({
    reference: tx.reference,
    orderReference: tx.orderReference,
    customerEmail: tx.customerEmail,
    customerName: tx.customerName,
    billingSummary: [tx.billingAddress, tx.billingAddress2, tx.billingCity, tx.billingRegion, tx.billingPostalCode, tx.billingCountry]
      .filter(Boolean).join(', '),
    paymentMethod: tx.paymentMethod,
    provider: tx.provider,
    cardBrand: tx.cardBrand,
    cardLast4: tx.cardLast4,
    subtotalAmount: tx.subtotalAmount,
    feeAmount: tx.feeAmount,
    amount: tx.amount,
    currency: tx.currency,
    status: tx.status,
    failureReason: tx.failureReason,
    createdAt: tx.createdAt,
    paidAt: tx.paidAt,
    redirectTo: redirectUrl
  });
}));

/* ------------------------------------------------------------------- admin */

app.post('/api/admin/login', asyncHandler(async (req, res) => {
  const ip = clientIp(req);
  const wait = sessions.lockRemaining(ip);
  if (wait) {
    return res.status(429).json({ error: 'Too many failed sign-in attempts', retryAfterMs: wait });
  }

  const body = req.body || {};
  const email = String(body.email || '').trim().toLowerCase();
  const pass = String(body.pass || body.password || '');

  const auth = await sessions.authenticate(email, pass);
  if (!auth.ok) {
    sessions.recordFailure(ip);
    return res.status(auth.status || 401).json({ error: auth.error });
  }

  sessions.clearFailures(ip);
  const created = await sessions.start(auth.user, ip);
  sessions.setCookie(res, created.rawToken, isSecureRequest(req));

  return res.json({
    ok: true,
    user: auth.user,
    expiresAt: created.expiresAt
  });
}));

app.post('/api/admin/logout', asyncHandler(async (req, res) => {
  const session = await sessions.from(req);
  if (session) await sessions.destroy(session.id);
  sessions.clearCookie(res, isSecureRequest(req));
  res.json({ ok: true });
}));

app.get('/api/admin/session', asyncHandler(async (req, res) => {
  const session = await sessions.from(req);
  if (!session) return res.status(401).json({ error: 'Not signed in' });
  res.json({
    ok: true,
    user: { id: session.userId, email: session.email, role: session.role },
    expiresAt: session.expiresAt
  });
}));

const guard = sessions.guard();

app.get('/api/transactions', guard, asyncHandler(async (req, res) => {
  const rows = await transactions.list({
    status: req.query.status,
    q: req.query.q
  });
  res.json({ count: rows.length, transactions: rows });
}));

function csvCell(value) {
  let str = String(value == null ? '' : value);
  if (/^[=+\-@\t\r]/.test(str)) str = "'" + str;
  return '"' + str.replace(/"/g, '""') + '"';
}

app.get('/api/transactions.csv', guard, asyncHandler(async (req, res) => {
  const rows = await transactions.list({
    status: req.query.status,
    q: req.query.q
  });
  const head = [
    'reference', 'orderReference', 'status', 'provider', 'paymentMethod',
    'cardBrand', 'cardLast4', 'subtotalAmount', 'feeAmount', 'amount', 'currency',
    'customerEmail', 'customerName', 'billingCountry', 'providerReference',
    'createdAt', 'paidAt'
  ];
  const body = [head.join(',')]
    .concat(rows.map((r) => head.map((k) => csvCell(r[k])).join(',')))
    .join('\n');
  res.type('text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="transactions.csv"');
  res.send(body + '\n');
}));

app.get('/api/redirects', guard, asyncHandler(async (req, res) => {
  res.json({ redirects: await redirects.list() });
}));

app.post('/api/redirects', guard, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const result = await redirects.add(body.url, body.label);
  if (!result.ok) return res.status(422).json({ error: result.message });
  res.status(201).json({ ok: true, redirect: result.entry });
}));

app.post('/api/redirects/:id/activate', guard, asyncHandler(async (req, res) => {
  const result = await redirects.activate(req.params.id);
  if (!result.ok) return res.status(404).json({ error: 'No such redirect' });
  res.json({ ok: true });
}));

app.delete('/api/redirects/:id', guard, asyncHandler(async (req, res) => {
  const result = await redirects.remove(req.params.id);
  if (!result.ok) return res.status(404).json({ error: 'No such redirect' });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------ static */

app.get('/admin', (req, res) => {
  res.sendFile(path.join(ROOT, 'admin.html'));
});

app.use(express.static(ROOT, { extensions: ['html'], index: 'index.html' }));

app.use((req, res) => {
  res.status(404).sendFile(path.join(ROOT, '404.html'));
});

// Express error handler (surfaces Supabase/network errors explicitly instead of failing silently).
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON' });
  }
  if (err instanceof SupabaseError) {
    console.error('[SupabaseError]', err.status, err.message);
    return res.status(err.status >= 500 ? 503 : err.status).json({ error: err.message });
  }
  console.error('[ServerError]', err);
  return res.status(500).json({ error: 'Internal server error' });
});

function startServer() {
  if (config.tlsKeyPath && config.tlsCertPath) {
    const tlsOpts = {
      key: fs.readFileSync(config.tlsKeyPath),
      cert: fs.readFileSync(config.tlsCertPath)
    };
    return https.createServer(tlsOpts, app).listen(config.port, config.host, () => {
      console.log('Checkout (HTTPS): https://localhost:' + config.port + '/');
      console.log('Admin (HTTPS):    https://localhost:' + config.port + '/admin');
    });
  }

  return http.createServer(app).listen(config.port, config.host, () => {
    console.log('Checkout: http://localhost:' + config.port + '/');
    console.log('Admin:    http://localhost:' + config.port + '/admin');
    console.log('Store:    ' + (config.supabase ? 'Supabase' : 'local JSON in data/'));
    console.log('Stripe:   ' + (config.stripe.enabled ? 'enabled' : 'not configured'));
    console.log('PayPal:   ' + (config.paypal.enabled ? 'enabled (' + config.paypal.env + ')' : 'not configured'));
  });
}

if (require.main === module) {
  startServer();
}

module.exports = { app, config, sessions, transactions, redirects, db, startServer };
