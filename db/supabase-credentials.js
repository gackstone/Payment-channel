'use strict';

/**
 * Admin credentials on Supabase. The admin_credentials table holds one row,
 * id = 1, with the root login. If the table is absent or empty the caller
 * falls back to the ADMIN_USER / ADMIN_PASS env values.
 */

function createCredentials(client) {
  let cached = null;
  return {
    backend: 'supabase',
    async get() {
      if (cached) return cached;
      let rows = null;
      try {
        rows = await client.select('admin_credentials', 'id=eq.1');
      } catch {
        return null;
      }
      if (!rows || !rows.length) return null;
      cached = { user: rows[0].username, pass: rows[0].password, mustChangePassword: rows[0].must_change_password === true };
      return cached;
    },
    forget() { cached = null; }
  };
}

module.exports = { createCredentials };
