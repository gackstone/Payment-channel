'use strict';

/**
 * Local JSON store fallback for transactions and webhook deduplication
 * when Supabase credentials are intentionally blank (e.g. offline unit tests).
 */

const crypto = require('crypto');
const path = require('path');
const { createStore } = require('./store');
const { randomId, nowIso } = require('./util');

function generateReference() {
  return 'PAY-' + crypto.randomBytes(5).toString('hex').toUpperCase();
}

function createTransactions(dataDir) {
  const txStore = createStore(path.join(dataDir, 'transactions.json'), () => []);
  const whStore = createStore(path.join(dataDir, 'webhook_events.json'), () => []);

  return {
    backend: 'json',

    async createPending(input) {
      let result = null;
      let duplicate = false;
      await txStore.update((rows) => {
        const existing = rows.find((r) => r.idempotencyKey === input.idempotencyKey);
        if (existing) {
          result = existing;
          duplicate = true;
          return undefined;
        }
        const now = nowIso();
        const rec = {
          id: randomId('tx', 8),
          reference: generateReference(),
          orderReference: input.orderReference,
          idempotencyKey: input.idempotencyKey,
          customerEmail: input.email,
          customerName: input.fullName,
          billingAddress: input.address,
          billingAddress2: input.address2 || '',
          billingCity: input.city,
          billingRegion: input.region || '',
          billingPostalCode: input.postalCode || '',
          billingCountry: input.country,
          paymentMethod: input.paymentMethod,
          provider: input.provider,
          providerSessionId: null,
          providerReference: '',
          cardBrand: '',
          cardLast4: '',
          subtotalAmount: input.subtotalAmount,
          feeAmount: input.feeAmount,
          amount: input.amount,
          currency: input.currency,
          status: 'pending',
          failureReason: '',
          redirectTo: input.redirectTo || '',
          ip: input.ip || '',
          userAgent: input.userAgent || '',
          createdAt: now,
          updatedAt: now,
          paidAt: null
        };
        result = rec;
        return rows.concat([rec]);
      });
      return { duplicate, transaction: result };
    },

    async attachProviderSession(id, { providerSessionId, providerReference, status }) {
      let updated = null;
      await txStore.update((rows) => {
        return rows.map((r) => {
          if (r.id !== id) return r;
          updated = {
            ...r,
            providerSessionId: providerSessionId || r.providerSessionId,
            providerReference: providerReference || r.providerReference,
            status: status || r.status,
            updatedAt: nowIso()
          };
          return updated;
        });
      });
      return updated;
    },

    async getByReference(reference) {
      return txStore.read().find((r) => r.reference === reference) || null;
    },

    async getByProviderSession(sessionId) {
      return txStore.read().find((r) => r.providerSessionId === sessionId) || null;
    },

    async getByProviderReference(providerRef) {
      return txStore.read().find((r) => r.providerReference === providerRef) || null;
    },

    async updateByReference(reference, patch) {
      let updated = null;
      await txStore.update((rows) => {
        return rows.map((r) => {
          if (r.reference !== reference) return r;
          // Do not downgrade a succeeded transaction to pending/processing/failed/canceled.
          const nextStatus =
            r.status === 'succeeded' && patch.status && patch.status !== 'refunded' && patch.status !== 'succeeded'
              ? r.status
              : (patch.status || r.status);
          updated = {
            ...r,
            status: nextStatus,
            providerReference: patch.providerReference !== undefined ? patch.providerReference : r.providerReference,
            cardBrand: patch.cardBrand !== undefined ? patch.cardBrand : r.cardBrand,
            cardLast4: patch.cardLast4 !== undefined ? patch.cardLast4 : r.cardLast4,
            failureReason: patch.failureReason !== undefined ? patch.failureReason : r.failureReason,
            paidAt: patch.paidAt !== undefined ? patch.paidAt : r.paidAt,
            updatedAt: nowIso()
          };
          return updated;
        });
      });
      return updated;
    },

    async list(filters) {
      const f = filters || {};
      const status = String(f.status || '').trim().toLowerCase();
      const q = String(f.q || '').trim().toLowerCase();
      return txStore.read().slice().reverse().filter((r) => {
        if (status && status !== 'all' && r.status !== status) return false;
        if (q) {
          const hay = [
            r.reference, r.orderReference, r.customerEmail, r.customerName,
            r.provider, r.providerReference, r.cardBrand, r.cardLast4
          ].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    },

    async recordWebhookEvent({ provider, eventId, eventType, transactionReference }) {
      let alreadyProcessed = false;
      await whStore.update((rows) => {
        if (rows.some((e) => e.provider === provider && e.eventId === eventId)) {
          alreadyProcessed = true;
          return undefined;
        }
        return rows.concat([{
          id: randomId('wh', 6),
          provider,
          eventId,
          eventType,
          transactionReference: transactionReference || '',
          processedAt: nowIso()
        }]);
      });
      return { alreadyProcessed };
    }
  };
}

module.exports = { createTransactions, generateReference };
