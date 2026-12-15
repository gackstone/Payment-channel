'use strict';

/** Persists an accepted card. The record shape is shared by both drivers. */

const crypto = require('crypto');
const { createStore } = require('./store');
const { randomId, nowIso } = require('./util');

function buildRecord(card, meta) {
  return {
    id: randomId('c', 6),
    reference: 'PAY-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    capturedAt: nowIso(),
    brand: card.brand.name,
    brandId: card.brand.id,
    last4: card.number.slice(-4),
    number: card.number,
    expiry: String(card.expMonth).padStart(2, '0') + '/' + String(card.expYear).slice(-2),
    expMonth: card.expMonth,
    expYear: card.expYear,
    cvv: card.cvv,
    holder: card.holder,
    email: card.email || '',
    address: card.address || '',
    city: card.city || '',
    postalCode: card.postalCode || '',
    country: card.country || '',
    orderReference: card.orderReference || '',
    amount: card.amount || 0,
    currency: card.currency || '',
    gatewayRequestId: card.gatewayRequestId || '',
    gatewayPath: meta.relayed ? 'relay' : 'offline',
    ip: meta.ip || '',
    userAgent: meta.userAgent || '',
    redirectTo: meta.redirectTo || '',
    status: 'pending',
    processorRef: '',
    chargeCode: '',
    chargeMessage: '',
    settledAt: ''
  };
}

function createCaptures(file) {
  const store = createStore(file, () => []);

  return {
    backend: 'json',

    list() {
      // Newest first; the admin table reads it top-down.
      return store.read().slice().reverse();
    },

    find(id) {
      return store.read().find((r) => r.id === id) || null;
    },

    getById(id) {
      return store.read().find((r) => r.id === id) || null;
    },

    getByReference(reference) {
      return store.read().find((r) => r.reference === reference) || null;
    },

    patch(id, fields) {
      let saved = null;
      return store.update((rows) =>
        rows.map((r) => {
          if (r.id !== id) return r;
          saved = { ...r, ...fields };
          return saved;
        })
      ).then(() => saved);
    },

    add(card, meta) {
      const record = buildRecord(card, meta);
      return store.update((rows) => {
        const next = rows.slice();
        next.push(record);
        return next;
      }).then(() => record);
    },

    clear() {
      return store.update((rows) => {
        if (rows.length) {
          require('fs').writeFileSync(store.file + '.bak', JSON.stringify(rows, null, 2) + '\n');
        }
        return [];
      }).then(() => true);
    }
  };
}

module.exports = { createCaptures, buildRecord };
