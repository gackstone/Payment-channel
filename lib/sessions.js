'use strict';

/**
 * Admin sessions: signed tokens kept in memory, so a restart logs everyone out.
 * The admin password is sent once at login instead of on every request.
 */

const crypto = require('crypto');
const { randomId, safeEquals, parseCookies } = require('./util');

const COOKIE = 'ccp_sid';

function createSessions(config, credentials) {
  const tokens = new Map();
  const failures = new Map();
  let source = 'env';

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
      const id = randomId('s', 24);
      tokens.set(id, { ip, expiresAt: Date.now() + config.sessionTtlMs });
      return id;
    },

    /** Returns the session for this request, or null. */
    from(req) {
      const id = parseCookies(req.headers.cookie)[COOKIE];
      if (!id) return null;
      const session = tokens.get(id);
      if (!session) return null;
      if (session.expiresAt <= Date.now()) {
        tokens.delete(id);
        return null;
      }
      session.expiresAt = Date.now() + config.sessionTtlMs;
      return { id, ...session };
    },

    /** Number of milliseconds left on a lockout, or 0 when not locked. */
    lockRemaining(ip) {
      const entry = failures.get(ip);
      if (!entry) return 0;
      const left = entry.lockedUntil - Date.now();
      if (left > 0) return left;
      // Lockout over: forget the history so the next attempt starts clean.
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

    /** Async so the login can come from the data layer (Supabase) too. */
    /**
     * The database wins while it is reachable: if the table answers, its row is
     * authoritative and the env pair is ignored (that is how the login gets
     * rotated without a redeploy). Only when the table is missing, empty or the
     * network is down does the env fallback take over.
     */
    async resolve() {
      if (credentials) {
        try {
          const fromDb = await credentials.get();
          if (fromDb) { source = 'database'; return fromDb; }
          source = 'env (database unreachable)';
        } catch {
          source = 'env (database unreachable)';
        }
      } else {
        source = 'env';
      }
      return { user: config.adminUser, pass: config.adminPass };
    },

    /** Where the last credential lookup came from, for the boot/health log. */
    source() { return source || 'env'; },

    async check(user, pass) {
      const expected = await this.resolve();
      return safeEquals(user, expected.user) && safeEquals(pass, expected.pass);
    },

    destroy(id) {
      tokens.delete(id);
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

    /** Express middleware for the admin API. */
    guard() {
      const self = this;
      return function guard(req, res, next) {
        if (self.from(req)) return next();
        res.status(401).json({ error: 'Not signed in' });
      };
    },

    get size() {
      return tokens.size;
    }
  };
}

module.exports = { createSessions };
