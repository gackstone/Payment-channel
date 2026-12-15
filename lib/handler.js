'use strict';

/**
 * Express-compatibility shim for Vercel serverless functions.
 *
 * Every file in /api exports `export default handler(req, res)` and the body of
 * each handler is the original Express route with the same (req, res) signature.
 * This module supplies the handful of things Express gave for free: a JSON body
 * parser, the security headers, the standard error mapping and the guard.
 *
 * Node 18+ on Vercel gives `req.body` as an already-parsed object for
 * application/json, so the parser only has to cope with the raw text fallback.
 */

const config = require('../config');
const { MAX_BODY } = require('./validate');
const { sessions } = require('./runtime');

function headers() {
  return {
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy':
      'geolocation=(), microphone=(), camera=(), payment=(), usb=(), ' +
      'magnetometer=(), gyroscope=(), accelerometer=(), ' +
      'interest-cohort=(), browsing-topics=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store'
  };
}

/** Express-style res helpers, installed on the raw ServerResponse. */
function decorate(res) {
  res.json = (body) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
    return res;
  };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.type = (value) => {
    res.setHeader('Content-Type', value);
    return res;
  };
  res.send = (body) => {
    res.end(body);
    return res;
  };
  return res;
}

function parseBody(req) {
  if (req.body !== undefined) return req.body;
  const type = String(req.headers['content-type'] || '');
  if (!type || type.indexOf('json') === -1) return {};
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > MAX_BODY) {
        req.destroy();
        resolve(null);
      }
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

/** Wraps a route body so it gets headers, parsing and Express's error mapping. */
function route(fn) {
  return async function handler(req, res) {
    decorate(res);
    for (const [name, value] of Object.entries(headers())) res.setHeader(name, value);
    try {
      req.body = await parseBody(req);
      if (req.body === null) {
        return res.status(400).json({ errors: { form: 'Malformed JSON' } });
      }
      return await fn(req, res);
    } catch (err) {
      if (err && err.type === 'entity.too.large') {
        return res.status(413).json({ errors: { form: 'Payload too large' } });
      }
      console.error(err);
      return res.status(500).json({ errors: { form: 'Server error' } });
    }
  };
}

/** Replaces `guard` from Express: 401 unless a valid session cookie is present. */
function guarded(fn) {
  return route(async function handler(req, res) {
    if (!sessions.from(req)) return res.status(401).json({ error: 'Not signed in' });
    return fn(req, res);
  });
}

/** Per-request helpers that Express used to provide. */
function isSecure(req) {
  return Boolean(config.forceHttps || req.headers['x-forwarded-proto'] === 'https');
}

function query(req) {
  if (!req.query) {
    const url = new URL(req.url, 'http://localhost');
    req.query = Object.fromEntries(url.searchParams);
  }
  return req.query;
}

module.exports = { route, guarded, isSecure, query };
