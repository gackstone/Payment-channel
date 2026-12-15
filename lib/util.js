'use strict';

/** Small helpers shared by the server: ids, tokens, timing-safe compare, cookies. */

const crypto = require('crypto');

function randomId(prefix, size) {
  return prefix + '_' + crypto.randomBytes(size || 9).toString('hex');
}

function nowIso() {
  return new Date().toISOString();
}

function abbreviate(value, head, tail) {
  const text = String(value == null ? '' : value);
  if (text.length <= head + tail) return text;
  return text.slice(0, head) + '…' + text.slice(-tail);
}

/** Length-independent, timing-safe string compare. */
function safeEquals(a, b) {
  const left = Buffer.from(String(a == null ? '' : a), 'utf8');
  const right = Buffer.from(String(b == null ? '' : b), 'utf8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function parseCookies(header) {
  const out = {};
  String(header || '')
    .split(';')
    .forEach((part) => {
      const idx = part.indexOf('=');
      if (idx === -1) return;
      const key = part.slice(0, idx).trim();
      if (!key) return;
      out[key] = decodeURIComponent(part.slice(idx + 1).trim());
    });
  return out;
}

/**
 * Visitor address. X-Forwarded-For is honoured only when TRUST_PROXY is on,
 * because otherwise any client can send its own header and forge an address.
 */
function clientIp(req, trustProxy) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
  }
  return req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
}

/**
 * Address for storage, per IP_MODE:
 *   hash  salted SHA-256, truncated — stable per visitor, not reversible
 *   plain the address as-is
 *   off   empty string
 * A blank salt is generated once per boot so the default never stores raw IPs.
 */
let fallbackSalt = '';

function hashIp(ip, salt) {
  const address = String(ip || '');
  if (!address) return '';
  if (!salt) {
    if (!fallbackSalt) fallbackSalt = crypto.randomBytes(16).toString('hex');
    salt = fallbackSalt;
  }
  return 'h_' + crypto.createHash('sha256').update(salt + '|' + address).digest('hex').slice(0, 24);
}

function storedIp(req, cfg) {
  const mode = String((cfg && cfg.ipMode) || 'hash').toLowerCase();
  if (mode === 'off') return '';
  const address = clientIp(req, Boolean(cfg && cfg.trustProxy));
  if (!address) return '';
  if (mode === 'plain') return address;
  return hashIp(address, (cfg && cfg.ipSalt) || '');
}

module.exports = { randomId, nowIso, abbreviate, safeEquals, parseCookies, clientIp, hashIp, storedIp };
