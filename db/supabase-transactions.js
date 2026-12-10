'use strict';

/**
 * Supabase transaction and webhook deduplication driver.
 * Stores PCI-compliant metadata only (never raw card numbers or CVVs).
 */

const { randomId, nowIso } = require('../lib/util');
const { generateReference } = require('../lib/transactions');

function mapRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    reference: r.reference,
    orderReference: r.order_reference,
    idempotencyKey: r.idempotency_key,
    customerEmail: r.customer_email,
    customerName: r.customer_name,
    billingAddress: r.billing_address,
    billingAddress2: r.billing_address2,
    billingCity: r.billing_city,
    billingRegion: r.billing_region,
    billingPostalCode: r.billing_postal_code,
    billingCountry: r.billing_country,
    paymentMethod: r.payment_method,
    provider: r.provider,
    providerSessionId: r.provider_session_id,
    providerReference: r.provider_reference,
    cardBrand: r.card_brand,
    cardLast4: r.card_last4,
    subtotalAmount: Number(r.subtotal_amount || 0),
    feeAmount: Number(r.fee_amount || 0),
    amount: Number(r.amount || 0),
    currency: r.currency,
    status: r.status,
    failureReason: r.failure_reason,
    redirectTo: r.redirect_to,
    ip: r.ip,
    userAgent: r.user_agent,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    paidAt: r.paid_at
  };
}

function createTransactions(client) {
  return {
    backend: 'supabase',

    async createPending(input) {
      const existingRows = await client.select(
        'transactions',
        `idempotency_key=eq.${encodeURIComponent(input.idempotencyKey)}&limit=1`
      );
      if (existingRows && existingRows[0]) {
        return { duplicate: true, transaction: mapRow(existingRows[0]) };
      }

      const row = {
        id: randomId('tx', 8),
        reference: generateReference(),
        order_reference: input.orderReference,
        idempotency_key: input.idempotencyKey,
        customer_email: input.email,
        customer_name: input.fullName,
        billing_address: input.address,
        billing_address2: input.address2 || '',
        billing_city: input.city,
        billing_region: input.region || '',
        billing_postal_code: input.postalCode || '',
        billing_country: input.country,
        payment_method: input.paymentMethod,
        provider: input.provider,
        provider_session_id: null,
        provider_reference: null,
        card_brand: '',
        card_last4: '',
        subtotal_amount: input.subtotalAmount,
        fee_amount: input.feeAmount,
        amount: input.amount,
        currency: input.currency,
        status: 'pending',
        failure_reason: '',
        redirect_to: input.redirectTo || '',
        ip: input.ip || '',
        user_agent: input.userAgent || ''
      };

      try {
        const inserted = await client.insert('transactions', row);
        return { duplicate: false, transaction: mapRow(inserted && inserted[0] ? inserted[0] : row) };
      } catch (err) {
        if (err && (err.status === 409 || err.code === '23505')) {
          const retryRows = await client.select(
            'transactions',
            `idempotency_key=eq.${encodeURIComponent(input.idempotencyKey)}&limit=1`
          );
          if (retryRows && retryRows[0]) {
            return { duplicate: true, transaction: mapRow(retryRows[0]) };
          }
        }
        throw err;
      }
    },

    async attachProviderSession(id, { providerSessionId, providerReference, status }) {
      const body = { updated_at: nowIso() };
      if (providerSessionId !== undefined) body.provider_session_id = providerSessionId;
      if (providerReference !== undefined) body.provider_reference = providerReference;
      if (status !== undefined) body.status = status;
      const rows = await client.patch('transactions', `id=eq.${encodeURIComponent(id)}`, body);
      return rows && rows[0] ? mapRow(rows[0]) : null;
    },

    async getByReference(reference) {
      const rows = await client.select(
        'transactions',
        `reference=eq.${encodeURIComponent(reference)}&limit=1`
      );
      return rows && rows[0] ? mapRow(rows[0]) : null;
    },

    async getByProviderSession(sessionId) {
      const rows = await client.select(
        'transactions',
        `provider_session_id=eq.${encodeURIComponent(sessionId)}&limit=1`
      );
      return rows && rows[0] ? mapRow(rows[0]) : null;
    },

    async getByProviderReference(providerRef) {
      const rows = await client.select(
        'transactions',
        `provider_reference=eq.${encodeURIComponent(providerRef)}&limit=1`
      );
      return rows && rows[0] ? mapRow(rows[0]) : null;
    },

    async updateByReference(reference, patch) {
      const current = await this.getByReference(reference);
      if (!current) return null;

      const body = { updated_at: nowIso() };
      if (patch.status) {
        if (!(current.status === 'succeeded' && patch.status !== 'refunded' && patch.status !== 'succeeded')) {
          body.status = patch.status;
        }
      }
      if (patch.providerReference !== undefined) body.provider_reference = patch.providerReference;
      if (patch.cardBrand !== undefined) body.card_brand = patch.cardBrand;
      if (patch.cardLast4 !== undefined) body.card_last4 = patch.cardLast4;
      if (patch.failureReason !== undefined) body.failure_reason = patch.failureReason;
      if (patch.paidAt !== undefined) body.paid_at = patch.paidAt;

      const rows = await client.patch('transactions', `reference=eq.${encodeURIComponent(reference)}`, body);
      return rows && rows[0] ? mapRow(rows[0]) : await this.getByReference(reference);
    },

    async list(filters) {
      const f = filters || {};
      const params = ['order=created_at.desc'];
      const status = String(f.status || '').trim().toLowerCase();
      if (status && status !== 'all') {
        params.push(`status=eq.${encodeURIComponent(status)}`);
      }
      const rows = await client.select('transactions', params.join('&'));
      const mapped = (rows || []).map(mapRow);
      const q = String(f.q || '').trim().toLowerCase();
      if (!q) return mapped;
      return mapped.filter((r) => {
        const hay = [
          r.reference, r.orderReference, r.customerEmail, r.customerName,
          r.provider, r.providerReference, r.cardBrand, r.cardLast4
        ].join(' ').toLowerCase();
        return hay.includes(q);
      });
    },

    async recordWebhookEvent({ provider, eventId, eventType, transactionReference }) {
      try {
        await client.insert('webhook_events', {
          id: randomId('wh', 6),
          provider,
          event_id: eventId,
          event_type: eventType,
          transaction_reference: transactionReference || ''
        });
        return { alreadyProcessed: false };
      } catch (err) {
        if (err && (err.status === 409 || err.code === '23505')) {
          return { alreadyProcessed: true };
        }
        throw err;
      }
    }
  };
}

module.exports = { createTransactions };
