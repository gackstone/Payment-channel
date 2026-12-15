'use strict';

/**
 * Process-wide singletons.
 *
 * Vercel keeps a lambda warm between requests, so a module-scope instance is
 * reused there and only rebuilt on a cold start. In-memory state (the session
 * Map, the login lockout) is therefore best-effort on serverless, which is why
 * sessions also carry a signed, stateless token: a cookie survives a cold start
 * even when the Map does not.
 */

const path = require('path');
const config = require('../config');
const { createSessions } = require('./sessions');
const { createCaptures } = require('./capture');
const { createRedirects } = require('./redirects');
const { ensure } = require('./store');
const { createClient } = require('../supabase/client');
const { getKey } = require('./crypto');
const supabaseCaptures = require('../db/supabase-captures');

// Fail fast: if a Supabase adapter is active but CARD_ENC_KEY is missing,
// the operator must explicitly opt into encryption or run the JSON store locally.
if (config.supabase && !process.env.CARD_ENC_KEY) {
  throw new Error('SUPABASE active but CARD_ENC_KEY not set; set CARD_ENC_KEY or use the JSON store locally.');
}
const supabaseRedirects = require('../db/supabase-redirects');
const supabaseCredentials = require('../db/supabase-credentials');

// Only /tmp is writable on Vercel; locally this stays inside the project.
// If running on Vercel without SUPABASE keys the app must fail fast rather than
// silently switching to the JSON store and potentially writing card data to /tmp.
if (process.env.VERCEL && !config.supabaseUrl && !config.supabaseKey) {
  throw new Error('Missing SUPABASE_URL and/or SUPABASE_SERVICE_ROLE_KEY on Vercel; set them env vars or use the JSON store locally.');
}
const DATA = process.env.DATA_DIR || (process.env.VERCEL ? '/tmp/ccp-data' : path.join(__dirname, '..', 'data'));

ensure(DATA, ['cards.json', 'redirects.json']);

let db = null;
if (config.supabase) db = createClient(config);

const captures = config.supabase
  ? supabaseCaptures.createCaptures(db, DATA)
  : createCaptures(path.join(DATA, 'cards.json'));

const redirects = config.supabase
  ? supabaseRedirects.createRedirects(db)
  : createRedirects(path.join(DATA, 'redirects.json'));

const credentials = config.supabase ? supabaseCredentials.createCredentials(db) : null;
const sessions = createSessions(config, credentials);

module.exports = { config, db, captures, redirects, credentials, sessions, DATA };
