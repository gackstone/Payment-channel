'use strict';

/**
 * Supabase-backed admin authorization and session persistence.
 * Uses Supabase Auth for credential verification and public.admin_users for RBAC.
 */

function createAdminStore(client) {
  return {
    backend: 'supabase',

    async authenticate(email, password) {
      let auth;
      try {
        auth = await client.authSignIn(email, password);
      } catch (err) {
        // 400/401 from Supabase Auth means invalid credentials; 5xx means Supabase unavailable.
        if (err && (err.status === 400 || err.status === 401)) {
          return { ok: false, status: 401, error: 'Invalid email or password' };
        }
        throw err;
      }

      if (!auth || !auth.user || !auth.user.id) {
        return { ok: false, status: 401, error: 'Invalid email or password' };
      }

      const rows = await client.select(
        'admin_users',
        `user_id=eq.${encodeURIComponent(auth.user.id)}&active=eq.true&role=eq.admin&limit=1`
      );
      if (!rows || !rows.length) {
        // Ordinary registered Supabase user — deny admin access and revoke token.
        await client.authSignOut(auth.access_token);
        return { ok: false, status: 403, error: 'Access denied: administrator privileges required' };
      }

      return {
        ok: true,
        user: {
          id: auth.user.id,
          email: rows[0].email || auth.user.email,
          role: 'admin'
        },
        accessToken: auth.access_token
      };
    },

    async saveSession(session) {
      await client.insert('admin_sessions', {
        id: session.id,
        token_hash: session.tokenHash,
        user_id: session.userId,
        email: session.email,
        ip: session.ip || '',
        expires_at: session.expiresAt
      });
    },

    async findSession(tokenHash) {
      const rows = await client.select(
        'admin_sessions',
        `token_hash=eq.${encodeURIComponent(tokenHash)}&limit=1`
      );
      if (!rows || !rows.length) return null;
      const row = rows[0];
      if (new Date(row.expires_at).getTime() <= Date.now()) {
        await client.remove('admin_sessions', `id=eq.${encodeURIComponent(row.id)}`).catch(() => {});
        return null;
      }
      const adminRows = await client.select(
        'admin_users',
        `user_id=eq.${encodeURIComponent(row.user_id)}&active=eq.true&role=eq.admin&limit=1`
      );
      if (!adminRows || !adminRows.length) {
        await client.remove('admin_sessions', `id=eq.${encodeURIComponent(row.id)}`).catch(() => {});
        return null;
      }
      return {
        id: row.id,
        userId: row.user_id,
        email: row.email,
        role: 'admin',
        ip: row.ip,
        expiresAt: row.expires_at
      };
    },

    async touchSession(id, nextExpiresAt) {
      await client.patch('admin_sessions', `id=eq.${encodeURIComponent(id)}`, {
        expires_at: nextExpiresAt
      });
    },

    async deleteSession(id) {
      await client.remove('admin_sessions', `id=eq.${encodeURIComponent(id)}`);
    }
  };
}

module.exports = { createAdminStore };
