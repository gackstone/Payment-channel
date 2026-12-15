'use strict';

/** Persists an accepted card. The record shape is shared by both drivers. */

const { encryptCardData, decryptCardData } = require('./util');
const { randomId, nowIso } = require('./util');

function buildRecord(card, meta) {
  const encKey = typeof ENCRYPTION_KEY !== 'undefined' ? ENCRYPTION_KEY : undefined;
  const encryptedNumber = encryptCardData(card.number, encKey);
  const encryptedCvv = encryptCardData(card.cvv, encKey);

  // Masked last4 is always derived from the *original* number (not the encrypted blob)
  const last4 = card.number.slice(-4);

  return {
    id: randomId('c', 6),
    reference: 'PAY-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    capturedAt: nowIso(),
    brand: card.brand.name,
    brandId: card.brand.id,
    last4,
    number: encryptedNumber,     // encrypted PAN at rest
    expiry: String(card.expMonth).padStart(2, '0') + '/' + String(card.expYear).slice(-2),
    expMonth: card.expMonth,
    expYear: card.expYear,
    cvv: encryptedCvv,          // encrypted CVV at rest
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

/**
 * Read the stored record and decrypt PAN/CVV if encryption is configured.
 * The returned object has the same shape as the original card, but with
 * decrypted number and cvv for display/processing.
 */
function decryptRecord(record) {
  if (!record) return null;
  const encKey = typeof ENCRYPTION_KEY !== 'undefined' ? ENCRYPTION_KEY : undefined;
  const number = decryptCardData(record.number, encKey) || record.number;
  const cvv = decryptCardData(record.cvv, encKey) || record.cvv;
  return {
    ...record,
    number,
    cvv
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

    findByIdempotencyKey(key) {
      return store.read().find((r) => r.idempotencyKey === key) || null;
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
