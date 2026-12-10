'use strict';

/** Redirect driver on Supabase. Same interface as lib/redirects.js. */

const { randomId } = require('../lib/util');
const { normalise, buildUrl } = require('../lib/redirects');

function map(r) {
  return { id: r.id, url: r.url, label: r.label, active: r.active, createdAt: r.created_at };
}

function createRedirects(client) {
  return {
    backend: 'supabase',
    normalise,
    buildUrl,
    async list() {
      const rows = await client.select('redirects', 'order=created_at.desc');
      return (rows || []).map(map);
    },
    async active() {
      const rows = await client.select('redirects', 'active=eq.true&limit=1');
      return rows && rows[0] ? map(rows[0]) : null;
    },
    async add(raw, label) {
      const checked = normalise(raw);
      if (!checked.ok) return checked;
      const entry = {
        id: randomId('r', 4), url: checked.url,
        label: String(label || '').slice(0, 60), active: false
      };
      await client.insert('redirects', entry);
      return { ok: true, entry: map(entry) };
    },
    async activate(id) {
      const rows = await client.select('redirects', 'id=eq.' + encodeURIComponent(id));
      if (!rows || !rows.length) return { ok: false };
      await client.patch('redirects', 'active=eq.true', { active: false });
      await client.patch('redirects', 'id=eq.' + encodeURIComponent(id), { active: true });
      return { ok: true };
    },
    async remove(id) {
      const rows = await client.select('redirects', 'id=eq.' + encodeURIComponent(id));
      if (!rows || !rows.length) return { ok: false };
      await client.remove('redirects', 'id=eq.' + encodeURIComponent(id));
      return { ok: true };
    }
  };
}

module.exports = { createRedirects };
