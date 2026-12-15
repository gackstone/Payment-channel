'use strict';

/**
 * Admin sessions.
 *
 * The token is signed, so it validates from the HMAC alone and survives a
 * Vercel cold start. The in-memory Map stays as an optimisation and keeps the
 * sliding-expiry behaviour on a warm instance; a token whose signature checks
 * out but which is unknown to the Map (cold start) is re-adopted rather than
 * rejected, so signing in once keeps working for the whole TTL.
 *
 * Logout of a cold-started token is not instant (there is nowhere durable to
 * keep a deny-list), but the token is short-lived and HttpOnly.
 */

const crypto = require('crypto');
const { randomId, safeEquals, parseCookies } = require('./util');

const COOKIE = 'ccp_sid';

function createSessions(config, credentials) {
  const tokens = new Map();
  const failures = new Map();
  let source = 'env';

  // Derived from a real secret when one is configured; otherwise a per-instance
  // random value, which is enough locally but signs everyone out on redeploy.
  const key = config.sessionSecret
    ? crypto.createHash('sha256').update(config.sessionSecret).digest()
    : crypto.randomBytes(32);

  function sign(payload) {
    return crypto.createHmac('sha256', key).update(payload).digest('base64url');
  }

  function issue(ip) {
    const expiresAt = Date.now() + config.sessionTtlMs;
    const payload = Buffer.from(JSON.stringify({ iat: Date.now(), exp: expiresAt, ip })).toString('base64url');
    return payload + '.' + sign(payload);
  }

  function read(token) {
    const [payload, mac] = String(token).split('.');
    if (!payload || !mac) return null;
    if (!safeEquals(mac, sign(payload))) return null;
    let data;
    try { data = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { return null; }
    if (!data || !(data.exp > Date.now())) return null;
    return data;
  }

  function sweep() {
    const now = Date.now();
    for (const [id, session] of tokens) {
      if (session.expiresAt <= now) tokens.delete(id);
    }
  }

  return {
    cookieName: COOKIE,

    start(ip) {
      sweep();
      const id = issue(ip);
      tokens.set(id, { ip, expiresAt: Date.now() + config.sessionTtlMs });
      return id;
    },

    /** Returns the session for this request, or null. */
    from(req) {
      const id = parseCookies(req.headers.cookie)[COOKIE];
      if (!id) return null;
      const known = tokens.get(id);
      if (known) {
        if (known.expiresAt <= Date.now()) {
          tokens.delete(id);
          return null;
        }
        // Slide on a warm instance, but never past the signed expiry.
        const claimed = read(id);
        const expiresAt = claimed ? Math.min(claimed.exp, Date.now() + config.sessionTtlMs) : known.expiresAt;
        const session = { id, ip: known.ip, expiresAt };
        tokens.set(id, session);
        return session;
      }
      const claimed = read(id);
      if (!claimed) return null;
      // Cold start: adopt the still-valid token instead of logging the admin out.
      const adopted = { id, ip: claimed.ip || '', expiresAt: claimed.exp };
      tokens.set(id, adopted);
      return adopted;
    },

    /** Milliseconds left on a lockout, or 0 when not locked. */
    lockRemaining(ip) {
      const entry = failures.get(ip);
      if (!entry) return 0;
      const left = entry.lockedUntil - Date.now();
      if (left > 0) return left;
      if (entry.lockedUntil) failures.delete(ip);
      return 0;
    },

    recordFailure(ip) {
      const entry = failures.get(ip) || { count: 0, lockedUntil: 0 };
      entry.count += 1;
      if (entry.count >= config.maxFailedLogins) {
        entry.count = 0;
        entry.lockedUntil = Date.now() + config.lockoutMs;
      }
      failures.set(ip, entry);
      return entry;
    },

    clearFailures(ip) {
      failures.delete(ip);
    },

    /**
     * The database wins while it is reachable: if the table answers, its row is
     * authoritative and the env pair is ignored. Only when the table is missing,
     * empty or unreachable does the env fallback take over.
     */
    async resolve() {
      if (credentials) {
        try {
          const fromDb = await credentials.get();
          if (fromDb) { source = 'database'; return fromDb; }
          source = 'env (database empty)';
        } catch {
          source = 'env (database unreachable)';
        }
      } else {
        source = 'env';
      }
      return { user: config.adminUser, pass: config.adminPass, mustChangePassword: config.adminPass === 'Admin123' };
    },

    source() { return source || 'env'; },

    async check(user, pass) {
      const expected = await this.resolve();
      return safeEquals(user, expected.user) && safeEquals(pass, expected.pass);
    },

    destroy(id) {
      if (id) tokens.delete(id);
    },

    setCookie(res, id, secure) {
      const parts = [
        COOKIE + '=' + id,
        'Path=/',
        'HttpOnly',
        'SameSite=Strict',
        'Max-Age=' + Math.floor(config.sessionTtlMs / 1000)
      ];
      if (secure) parts.push('Secure');
      res.setHeader('Set-Cookie', parts.join('; '));
    },

    clearCookie(res) {
      res.setHeader('Set-Cookie', COOKIE + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
    },

    get size() {
      return tokens.size;
    }
  };
}

module.exports = { createSessions };
