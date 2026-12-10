'use strict';

/**
 * Server-side payment provider integration (Stripe & PayPal).
 * - Creates hosted checkout sessions / orders server-side with idempotency keys.
 * - Verifies webhook signatures before updating transaction statuses.
 * - Never handles or stores raw card numbers or CVVs.
 */

const crypto = require('crypto');

function computeAmounts(config) {
  const order = (config && config.order) || {};
  const subtotalCents = Math.max(0, Math.round(Number(order.amount || 0) * 100));
  const feePercent = Math.max(0, Number(order.feePercent || 0));
  const feeFixedCents = Math.max(0, Math.round(Number(order.feeFixed || 0) * 100));
  const feeCents = Math.round((subtotalCents * feePercent) / 100) + feeFixedCents;
  const totalCents = subtotalCents + feeCents;
  return {
    subtotalCents,
    feeCents,
    totalCents,
    subtotalAmount: subtotalCents / 100,
    feeAmount: feeCents / 100,
    totalAmount: totalCents / 100,
    currency: String(order.currency || 'USD').toUpperCase()
  };
}

function safeHexEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ Stripe */

async function createStripeCheckoutSession({ transaction, config, origin }) {
  if (!config.stripe || !config.stripe.enabled) {
    throw new Error('Stripe is not configured');
  }
  const params = new URLSearchParams();
  params.set('mode', 'payment');
  params.set('payment_method_types[0]', 'card');
  params.set('customer_email', transaction.customerEmail);
  params.set('client_reference_id', transaction.reference);
  params.set('metadata[transaction_id]', transaction.id);
  params.set('metadata[reference]', transaction.reference);
  params.set('metadata[order_reference]', transaction.orderReference);
  params.set('payment_intent_data[metadata][transaction_id]', transaction.id);
  params.set('payment_intent_data[metadata][reference]', transaction.reference);

  const cur = String(transaction.currency || 'USD').toLowerCase();
  const subtotalCents = Math.round(Number(transaction.subtotalAmount || 0) * 100);
  const feeCents = Math.round(Number(transaction.feeAmount || 0) * 100);

  params.set('line_items[0][price_data][currency]', cur);
  params.set('line_items[0][price_data][product_data][name]', (config.order && config.order.description) || transaction.orderReference);
  params.set('line_items[0][price_data][unit_amount]', String(subtotalCents));
  params.set('line_items[0][quantity]', '1');

  if (feeCents > 0) {
    params.set('line_items[1][price_data][currency]', cur);
    params.set('line_items[1][price_data][product_data][name]', 'Processing fee');
    params.set('line_items[1][price_data][unit_amount]', String(feeCents));
    params.set('line_items[1][quantity]', '1');
  }

  params.set(
    'success_url',
    `${origin}/?checkout=success&provider=stripe&ref=${encodeURIComponent(transaction.reference)}&session_id={CHECKOUT_SESSION_ID}`
  );
  params.set(
    'cancel_url',
    `${origin}/?checkout=cancel&provider=stripe&ref=${encodeURIComponent(transaction.reference)}`
  );

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + config.stripe.secretKey,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': transaction.idempotencyKey
    },
    body: params.toString(),
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id || !data.url) {
    const msg = (data && data.error && data.error.message) || `Stripe error (${res.status})`;
    const err = new Error(msg);
    err.status = 502;
    throw err;
  }
  return {
    providerSessionId: data.id,
    providerReference: data.payment_intent || '',
    checkoutUrl: data.url
  };
}

function verifyStripeSignature(rawBody, signatureHeader, webhookSecret, toleranceSec = 300) {
  if (!rawBody || !signatureHeader || !webhookSecret) {
    return { ok: false, error: 'Missing webhook signature or secret' };
  }
  const parts = String(signatureHeader).split(',').map((p) => p.trim());
  let timestamp = '';
  const v1Sigs = [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq);
    const v = part.slice(eq + 1);
    if (k === 't') timestamp = v;
    if (k === 'v1') v1Sigs.push(v);
  }
  if (!/^\d+$/.test(timestamp) || !v1Sigs.length) {
    return { ok: false, error: 'Malformed Stripe-Signature header' };
  }
  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (age > toleranceSec) {
    return { ok: false, error: 'Webhook timestamp outside tolerance' };
  }
  const payload = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${payload}`, 'utf8')
    .digest('hex');

  const valid = v1Sigs.some((sig) => safeHexEqual(sig, expected));
  if (!valid) {
    return { ok: false, error: 'Invalid Stripe webhook signature' };
  }
  return { ok: true };
}

async function fetchStripeCardDetails(paymentIntentId, config) {
  if (!paymentIntentId || !config.stripe || !config.stripe.secretKey) return {};
  try {
    const res = await fetch(
      `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(paymentIntentId)}?expand[]=latest_charge`,
      {
        headers: { Authorization: 'Bearer ' + config.stripe.secretKey },
        signal: AbortSignal.timeout(8000)
      }
    );
    if (!res.ok) return {};
    const pi = await res.json();
    const card = pi && pi.latest_charge && pi.latest_charge.payment_method_details && pi.latest_charge.payment_method_details.card;
    if (!card) return {};
    return {
      cardBrand: String(card.brand || '').toUpperCase(),
      cardLast4: String(card.last4 || '')
    };
  } catch {
    return {};
  }
}

/* ------------------------------------------------------------------ PayPal */

async function getPayPalAccessToken(config) {
  const auth = Buffer.from(`${config.paypal.clientId}:${config.paypal.clientSecret}`).toString('base64');
  const res = await fetch(`${config.paypal.apiBase}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + auth,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(12000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const err = new Error(data.error_description || `PayPal auth failed (${res.status})`);
    err.status = 502;
    throw err;
  }
  return data.access_token;
}

async function createPayPalOrder({ transaction, config, origin }) {
  if (!config.paypal || !config.paypal.enabled) {
    throw new Error('PayPal is not configured');
  }
  const token = await getPayPalAccessToken(config);
  const res = await fetch(`${config.paypal.apiBase}/v2/checkout/orders`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'PayPal-Request-Id': transaction.idempotencyKey
    },
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: transaction.orderReference,
          custom_id: transaction.reference,
          description: (config.order && config.order.description) || transaction.orderReference,
          amount: {
            currency_code: transaction.currency,
            value: Number(transaction.amount).toFixed(2),
            breakdown: {
              item_total: {
                currency_code: transaction.currency,
                value: Number(transaction.subtotalAmount).toFixed(2)
              },
              handling: {
                currency_code: transaction.currency,
                value: Number(transaction.feeAmount).toFixed(2)
              }
            }
          }
        }
      ],
      application_context: {
        brand_name: config.brandName || 'Aurora Pay',
        landing_page: 'LOGIN',
        user_action: 'PAY_NOW',
        return_url: `${origin}/?checkout=paypal-return&provider=paypal&ref=${encodeURIComponent(transaction.reference)}`,
        cancel_url: `${origin}/?checkout=cancel&provider=paypal&ref=${encodeURIComponent(transaction.reference)}`
      }
    }),
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json().catch(() => ({}));
  const approveLink = Array.isArray(data.links) ? data.links.find((l) => l.rel === 'approve') : null;
  if (!res.ok || !data.id || !approveLink || !approveLink.href) {
    const msg = (data && data.message) || `PayPal order error (${res.status})`;
    const err = new Error(msg);
    err.status = 502;
    throw err;
  }
  return {
    providerSessionId: data.id,
    providerReference: data.id,
    checkoutUrl: approveLink.href
  };
}

async function capturePayPalOrder({ orderId, config }) {
  const token = await getPayPalAccessToken(config);
  const res = await fetch(`${config.paypal.apiBase}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data && data.message) || `PayPal capture failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status >= 400 && res.status < 500 ? 400 : 502;
    throw err;
  }
  const capture = data.purchase_units && data.purchase_units[0] &&
    data.purchase_units[0].payments && data.purchase_units[0].payments.captures &&
    data.purchase_units[0].payments.captures[0];
  return {
    orderStatus: data.status,
    captureId: capture ? capture.id : '',
    captureStatus: capture ? capture.status : ''
  };
}

async function verifyPayPalWebhook({ headers, parsedEvent, config }) {
  if (!config.paypal || !config.paypal.enabled) {
    return { ok: false, error: 'PayPal is not configured' };
  }
  const transmissionId = headers['paypal-transmission-id'];
  const transmissionTime = headers['paypal-transmission-time'];
  const certUrl = headers['paypal-cert-url'];
  const authAlgo = headers['paypal-auth-algo'];
  const transmissionSig = headers['paypal-transmission-sig'];

  if (!transmissionId || !transmissionTime || !certUrl || !authAlgo || !transmissionSig) {
    return { ok: false, error: 'Missing PayPal webhook signature headers' };
  }

  const token = await getPayPalAccessToken(config);
  const res = await fetch(`${config.paypal.apiBase}/v1/notifications/verify-webhook-signature`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      auth_algo: authAlgo,
      cert_url: certUrl,
      transmission_id: transmissionId,
      transmission_sig: transmissionSig,
      transmission_time: transmissionTime,
      webhook_id: config.paypal.webhookId,
      webhook_event: parsedEvent
    }),
    signal: AbortSignal.timeout(12000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.verification_status !== 'SUCCESS') {
    return { ok: false, error: 'PayPal webhook signature verification failed' };
  }
  return { ok: true };
}

module.exports = {
  computeAmounts,
  createStripeCheckoutSession,
  verifyStripeSignature,
  fetchStripeCardDetails,
  createPayPalOrder,
  capturePayPalOrder,
  verifyPayPalWebhook
};
