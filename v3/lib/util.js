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

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
}

module.exports = { randomId, nowIso, abbreviate, safeEquals, parseCookies, clientIp };
