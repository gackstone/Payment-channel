'use strict';

/**
 * Central configuration. Everything here can be overridden by an environment
 * variable (the variable name is given next to each value), so a live deploy
 * never needs a code edit.
 */

function env(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

const config = {
  port: Number(env('PORT', 3000)),
  host: env('HOST', '0.0.0.0'),

  // Root admin credentials. Change them before this goes live.
  adminUser: env('ADMIN_USER', 'Admin'),
  adminPass: env('ADMIN_PASS', 'Admin123'),

  // Session settings.
  sessionTtlMs: Number(env('SESSION_TTL_MINUTES', 120)) * 60 * 1000,
  maxFailedLogins: Number(env('MAX_FAILED_LOGINS', 5)),
  lockoutMs: Number(env('LOCKOUT_MINUTES', 15)) * 60 * 1000,

  // Supabase. Blank means the JSON file store is used.
  supabaseUrl: env('SUPABASE_URL', ''),
  supabaseKey: env('SUPABASE_SERVICE_ROLE_KEY', ''),
  supabasePublishableKey: env('SUPABASE_PUBLISHABLE_KEY', ''),
  databaseUrl: env('DATABASE_URL', ''),

  // HMAC key for the session cookie. Blank generates a per-instance key, which
  // is fine locally but signs everyone out on every cold start.
  sessionSecret: env('SESSION_SECRET', ''),

  // Set true when every request reaches the app over TLS (always the case on
  // Vercel), so the session cookie gets Secure even without a proxy header.
  forceHttps: env('FORCE_HTTPS', '').toLowerCase() === 'true' || Boolean(process.env.VERCEL),

  // Outbound relay behind /api/gateway.
  proxyTimeoutMs: Number(env('PROXY_TIMEOUT_MS', 8000)),

  // Charge provider. none = capture only, never charged; stub = local simulator;
  // sandbox/live post to CHARGE_PROCESSOR_URL.
  chargeProvider: env('CHARGE_PROVIDER', 'none').toLowerCase(),
  processorUrl: env('CHARGE_PROCESSOR_URL', ''),
  processorSecret: env('CHARGE_PROCESSOR_SECRET', ''),
  processorTimeoutMs: Number(env('CHARGE_TIMEOUT_MS', 10000)),
  chargeRetryMs: Number(env('CHARGE_RETRY_MS', 400)),

  // 3-D Secure / SCA (Strong Customer Authentication).
  // When enabled with sandbox/live provider, the checkout redirects to a hosted
  // 3DS challenge page before confirming the capture. Without 3DS, capture-only
  // means no liability shift — the merchant bears full fraud risk for raw PAN data.
  threeDSecure: {
    enabled: env('THREE_DS_ENABLED', 'false').toLowerCase() === 'true',
    host: env('THREE_DS_HOST', ''),
    merchantId: env('THREE_DS_MERCHANT_ID', ''),
    profileId: env('THREE_DS_PROFILE_ID', '')
  },

  // Outbound proxy for the charge path only. Blank means direct, exactly as before.
  proxyUrl: env('CHARGE_PROXY_URL', ''),

  // Visitor address handling: hash (default, salted sha256 truncated), plain, off.
  ipMode: env('IP_MODE', 'hash').toLowerCase(),
  ipSalt: env('IP_SALT', ''),
  // Only correct behind a real reverse proxy: otherwise X-Forwarded-For is forgeable.
  trustProxy: env('TRUST_PROXY', 'false').toLowerCase() === 'true',

  // Webhook signing secret. Blank means /api/webhook refuses everything.
  webhookSecret: env('WEBHOOK_SECRET', ''),

  // Envelope encryption key for PAN and CVV at rest (AES-256-GCM).
  // Base64-encoded 32-byte key stored in ENV; never committed to repo.
  encryptionKey: env('ENCRYPTION_KEY', ''),

  // Branding.
  brandName: env('BRAND_NAME', 'Aurora Pay'),
  merchantName: env('MERCHANT_NAME', 'Northwind Supply Co.'),
  descriptor: env('STATEMENT_DESCRIPTOR', 'NWSUPPLY'),

  // Order shown on the checkout summary.
  order: {
    reference: env('ORDER_REFERENCE', 'ORD-4821'),
    description: env('ORDER_DESCRIPTION', 'Goods order, 2 items'),
    amount: Number(env('ORDER_AMOUNT', 129.5)),
    currency: env('ORDER_CURRENCY', 'USD')
  }
};

config.supabase = Boolean(config.supabaseUrl && config.supabaseKey);

module.exports = config;
