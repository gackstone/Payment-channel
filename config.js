'use strict';

/**
 * Central configuration loaded from environment variables.
 * Never hardcode secrets or administrator credentials in source code.
 */

function env(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

const nodeEnv = env('NODE_ENV', 'development');
const stripeSecretKey = env('STRIPE_SECRET_KEY', '');
const stripePublishableKey = env('STRIPE_PUBLISHABLE_KEY', '');
const stripeWebhookSecret = env('STRIPE_WEBHOOK_SECRET', '');
const paypalClientId = env('PAYPAL_CLIENT_ID', '');
const paypalClientSecret = env('PAYPAL_CLIENT_SECRET', '');
const paypalWebhookId = env('PAYPAL_WEBHOOK_ID', '');
const paypalEnv = env('PAYPAL_ENV', 'sandbox') === 'live' ? 'live' : 'sandbox';

const stripeEnabled = Boolean(stripeSecretKey && stripeWebhookSecret);
const paypalEnabled = Boolean(paypalClientId && paypalClientSecret && paypalWebhookId);

const enabledBrands = [];
if (paypalEnabled) enabledBrands.push('paypal');
if (stripeEnabled) enabledBrands.push('visa', 'mastercard', 'amex');

const config = {
  nodeEnv,
  isProduction: nodeEnv === 'production',
  forceHttps: env('FORCE_HTTPS', '') === 'true' || nodeEnv === 'production',
  trustProxy: Number(env('TRUST_PROXY', 1)),
  port: Number(env('PORT', 3000)),
  host: env('HOST', '0.0.0.0'),
  appUrl: env('APP_URL', '').replace(/\/+$/, ''),

  // Optional native TLS certificates (for direct HTTPS without a reverse proxy).
  tlsKeyPath: env('TLS_KEY_PATH', ''),
  tlsCertPath: env('TLS_CERT_PATH', ''),

  // Session & rate-limiting settings.
  sessionSecret: env('SESSION_SECRET', ''),
  sessionTtlMs: Number(env('SESSION_TTL_MINUTES', 120)) * 60 * 1000,
  maxFailedLogins: Number(env('MAX_FAILED_LOGINS', 5)),
  lockoutMs: Number(env('LOCKOUT_MINUTES', 15)) * 60 * 1000,

  // Supabase backend configuration.
  supabaseUrl: env('SUPABASE_URL', '').replace(/\/+$/, ''),
  supabaseKey: env('SUPABASE_SERVICE_ROLE_KEY', ''),
  supabasePublishableKey: env('SUPABASE_PUBLISHABLE_KEY', ''),
  databaseUrl: env('DATABASE_URL', ''),

  // Payment providers (server-side only except publishable key).
  stripe: {
    enabled: stripeEnabled,
    secretKey: stripeSecretKey,
    publishableKey: stripePublishableKey,
    webhookSecret: stripeWebhookSecret
  },
  paypal: {
    enabled: paypalEnabled,
    clientId: paypalClientId,
    clientSecret: paypalClientSecret,
    webhookId: paypalWebhookId,
    env: paypalEnv,
    apiBase: paypalEnv === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com'
  },
  enabledBrands,

  // Branding & order configuration.
  brandName: env('BRAND_NAME', 'Aurora Pay'),
  merchantName: env('MERCHANT_NAME', 'Northwind Supply Co.'),
  descriptor: env('STATEMENT_DESCRIPTOR', 'NWSUPPLY'),

  order: {
    reference: env('ORDER_REFERENCE', 'ORD-4821'),
    description: env('ORDER_DESCRIPTION', 'Goods order, 2 items'),
    amount: Number(env('ORDER_AMOUNT', 129.5)),
    currency: env('ORDER_CURRENCY', 'USD').toUpperCase(),
    feePercent: Number(env('PROCESSING_FEE_PERCENT', 0)),
    feeFixed: Number(env('PROCESSING_FEE_FIXED', 0))
  }
};

config.supabase = Boolean(config.supabaseUrl && config.supabaseKey);

module.exports = config;
