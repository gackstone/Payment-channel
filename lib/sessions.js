'use strict';

/**
 * Admin sessions and lockout protection.
 * - Authenticates via Supabase Auth + admin_users RBAC when Supabase is configured.
 * - Persists hashed session tokens in Supabase (or local JSON in offline test mode).
 * - Never hardcodes default administrator passwords.
 */

const crypto = require('crypto');
const path = require('path');
const { randomId, parseCookies } = require('./util');
const { createStore } = require('./store');

const COOKIE = 'ccp_sid';

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function createLocalAdminStore(dataDir) {
  const sessionsStore = createStore(path.join(dataDir, 'admin_sessions.json'), () => []);
  return {
    backend: 'json',
    async authenticate() {
      return { ok: false, status: 503, error: 'Supabase Auth is required for administrator sign-in' };
    },
    async saveSession(session) {
      await sessionsStore.update((rows) => rows.concat([session]));
    },
    async findSession(tokenHash) {
      const rows = sessionsStore.read();
      const row = rows.find((r) => r.tokenHash === tokenHash);
      if (!row) return null;
      if (new Date(row.expiresAt).getTime() <= Date.now()) {
        await this.deleteSession(row.id);
        return null;
      }
      return row;
    },
    async touchSession(id, nextExpiresAt) {
      await sessionsStore.update((rows) =>
        rows.map((r) => (r.id === id ? { ...r, expiresAt: nextExpiresAt } : r))
      );
    },
    async deleteSession(id) {
      await sessionsStore.update((rows) => rows.filter((r) => r.id !== id));
    }
  };
}

function createSessions(config, adminStore, dataDir) {
  const store = adminStore || createLocalAdminStore(dataDir || path.join(__dirname, '..', 'data'));
  const failures = new Map();

  return {
    cookieName: COOKIE,

    async authenticate(email, password) {
      const normalizedEmail = String(email || '').trim().toLowerCase();
      if (!normalizedEmail || !password) {
        return { ok: false, status: 400, error: 'Email and password are required' };
      }
      return store.authenticate(normalizedEmail, String(password));
    },

    async start(user, ip) {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);
      const id = randomId('sess', 8);
      const expiresAt = new Date(Date.now() + config.sessionTtlMs).toISOString();
      await store.saveSession({
        id,
        tokenHash,
        userId: user.id,
        email: user.email,
        role: 'admin',
        ip: ip || '',
        expiresAt
      });
      return { rawToken, id, expiresAt };
    },

    async from(req) {
      const rawToken = parseCookies(req.headers.cookie)[COOKIE];
      if (!rawToken) return null;
      const tokenHash = hashToken(rawToken);
      const session = await store.findSession(tokenHash);
      if (!session) return null;
      const nextExpiresAt = new Date(Date.now() + config.sessionTtlMs).toISOString();
      await store.touchSession(session.id, nextExpiresAt).catch(() => {});
      return { ...session, expiresAt: nextExpiresAt };
    },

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

    async destroy(id) {
      if (id) await store.deleteSession(id);
    },

    setCookie(res, rawToken, secure) {
      const parts = [
        COOKIE + '=' + rawToken,
        'Path=/',
        'HttpOnly',
        'SameSite=Strict',
        'Max-Age=' + Math.floor(config.sessionTtlMs / 1000)
      ];
      if (secure || config.isProduction) parts.push('Secure');
      res.setHeader('Set-Cookie', parts.join('; '));
    },

    clearCookie(res, secure) {
      const parts = [
        COOKIE + '=',
        'Path=/',
        'HttpOnly',
        'SameSite=Strict',
        'Max-Age=0'
      ];
      if (secure || config.isProduction) parts.push('Secure');
      res.setHeader('Set-Cookie', parts.join('; '));
    },

    guard() {
      const self = this;
      return async function guard(req, res, next) {
        try {
          const session = await self.from(req);
          if (!session || session.role !== 'admin') {
            return res.status(401).json({ error: 'Session expired or not signed in' });
          }
          req.adminSession = session;
          return next();
        } catch (err) {
          return next(err);
        }
      };
    }
  };
}

module.exports = { createSessions, hashToken };
