'use strict';

/**
 * Thin Supabase REST client. No SDK and no npm dependency: everything goes to
 * the PostgREST endpoint over global fetch, authenticated with the service-role
 * key, so the server keeps working on a Node install with express alone.
 */

function createClient(config) {
  const base = String(config.supabaseUrl || '').replace(/\/+$/, '') + '/rest/v1/';
  const key = config.supabaseKey || '';

  async function request(path, options) {
    const opts = options || {};
    const headers = Object.assign(
      { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      opts.headers || {}
    );
    const res = await fetch(base + path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = text; }
    }
    if (!res.ok && res.status !== 404) {
      const err = new Error('Supabase ' + res.status + ': ' + (typeof data === 'string' ? data : JSON.stringify(data)));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  return {
    select(table, query) {
      return request(table + '?select=*' + (query ? '&' + query : ''));
    },
    insert(table, row) {
      return request(table, { method: 'POST', headers: { Prefer: 'return=representation' }, body: row });
    },
    patch(table, query, body) {
      return request(table + '?' + query, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body });
    },
    remove(table, query) {
      return request(table + '?' + query, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
    }
  };
}

module.exports = { createClient };
