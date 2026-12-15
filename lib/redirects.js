'use strict';

/** Redirect destinations, managed from the admin portal. */

const { createStore } = require('./store');
const { randomId } = require('./util');

function normalise(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (!value) return { ok: false, message: 'Enter a URL' };
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, message: 'That is not a valid URL' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, message: 'Use http:// or https://' };
  }
  if (value.length > 500) return { ok: false, message: 'URL is too long' };
  return { ok: true, url: url.toString() };
}

function buildUrl(entry, params) {
  const url = new URL(entry.url);
  url.searchParams.set('ref', params.reference);
  url.searchParams.set('last4', params.last4);
  url.searchParams.set('amount', String(params.amount));
  return url.toString();
}

function createRedirects(file) {
  const store = createStore(file, () => []);

  return {
    backend: 'json',
    normalise,
    buildUrl,

    list() {
      return store.read();
    },

    active() {
      return store.read().find((r) => r.active) || null;
    },

    add(raw, label) {
      const checked = normalise(raw);
      if (!checked.ok) return checked;
      const entry = {
        id: randomId('r', 4),
        url: checked.url,
        label: String(label || '').slice(0, 60),
        active: false,
        createdAt: new Date().toISOString()
      };
      return store.update((rows) => rows.concat([entry])).then(() => ({ ok: true, entry }));
    },

    activate(id) {
      return store.update((rows) => {
        const hit = rows.find((r) => r.id === id);
        if (!hit) return undefined;
        return rows.map((r) => ({ ...r, active: r.id === id }));
      }).then((rows) => ({ ok: rows.some((r) => r.id === id) }));
    },

    remove(id) {
      return store.update((rows) => {
        if (!rows.some((r) => r.id === id)) return undefined;
        return rows.filter((r) => r.id !== id);
      }).then((rows) => ({ ok: !rows.some((r) => r.id === id) }));
    }
  };
}

module.exports = { createRedirects, normalise, buildUrl };
