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

  // Outbound relay behind /api/gateway.
  proxyTimeoutMs: Number(env('PROXY_TIMEOUT_MS', 8000)),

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
