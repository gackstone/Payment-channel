'use strict';

/**
 * Supabase REST + Auth client over native fetch.
 * Explicitly throws typed errors when Supabase is unreachable or rejects a query
 * so the application never fails silently.
 */

class SupabaseError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.name = 'SupabaseError';
    this.status = status || 503;
    this.code = code || 'SUPABASE_ERROR';
    this.details = details || null;
  }
}

function createClient(config) {
  const rootUrl = String(config.supabaseUrl || '').replace(/\/+$/, '');
  const restBase = rootUrl + '/rest/v1/';
  const authBase = rootUrl + '/auth/v1/';
  const serviceKey = config.supabaseKey || '';
  const publishableKey = config.supabasePublishableKey || config.supabaseKey || '';

  async function request(url, options) {
    const opts = options || {};
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs || 10000);

    try {
      const res = await fetch(url, {
        method: opts.method || 'GET',
        headers: opts.headers || {},
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal
      });
      const text = await res.text();
      let data = null;
      if (text) {
        try { data = JSON.parse(text); } catch { data = text; }
      }
      if (!res.ok) {
        const msg = (data && (data.message || data.error_description || data.msg || data.error)) || res.statusText || 'Request failed';
        throw new SupabaseError(`Supabase ${res.status}: ${msg}`, res.status, data && data.code, data);
      }
      return data;
    } catch (err) {
      if (err instanceof SupabaseError) throw err;
      const reason = err && err.name === 'AbortError' ? 'Request timed out' : (err && err.message) || 'Network error';
      throw new SupabaseError(`Supabase unavailable: ${reason}`, 503, 'SUPABASE_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
    }
  }

  function serviceHeaders(extra) {
    return Object.assign(
      {
        apikey: serviceKey,
        Authorization: 'Bearer ' + serviceKey,
        'Content-Type': 'application/json'
      },
      extra || {}
    );
  }

  return {
    SupabaseError,

    select(table, query) {
      const qs = query ? '?select=*&' + query : '?select=*';
      return request(restBase + table + qs, { headers: serviceHeaders() });
    },

    insert(table, row) {
      return request(restBase + table, {
        method: 'POST',
        headers: serviceHeaders({ Prefer: 'return=representation' }),
        body: row
      });
    },

    patch(table, query, body) {
      return request(restBase + table + '?' + query, {
        method: 'PATCH',
        headers: serviceHeaders({ Prefer: 'return=representation' }),
        body
      });
    },

    remove(table, query) {
      return request(restBase + table + '?' + query, {
        method: 'DELETE',
        headers: serviceHeaders({ Prefer: 'return=minimal' })
      });
    },

    async healthCheck() {
      await request(restBase + 'transactions?select=id&limit=1', {
        headers: serviceHeaders(),
        timeoutMs: 5000
      });
      return true;
    },

    async authSignIn(email, password) {
      return request(authBase + 'token?grant_type=password', {
        method: 'POST',
        headers: {
          apikey: publishableKey,
          'Content-Type': 'application/json'
        },
        body: { email, password }
      });
    },

    async authGetUser(accessToken) {
      return request(authBase + 'user', {
        method: 'GET',
        headers: {
          apikey: publishableKey,
          Authorization: 'Bearer ' + accessToken
        }
      });
    },

    async authSignOut(accessToken) {
      if (!accessToken) return true;
      try {
        await request(authBase + 'logout', {
          method: 'POST',
          headers: {
            apikey: publishableKey,
            Authorization: 'Bearer ' + accessToken
          }
        });
      } catch {
        // Session may already be expired on Supabase Auth; local revocation still succeeds.
      }
      return true;
    }
  };
}

module.exports = { createClient, SupabaseError };
