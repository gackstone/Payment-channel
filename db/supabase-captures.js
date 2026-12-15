'use strict';

/** Capture driver on Supabase. Same interface as lib/capture.js. */

const path = require('path');
const fs = require('fs');
const { buildRecord } = require('../lib/capture');

function createCaptures(client, dataDir) {
  return {
    backend: 'supabase',
    async list() {
      const rows = await client.select('cards', 'order=captured_at.desc');
      return (rows || []).map((r) => ({
        id: r.id, reference: r.reference, capturedAt: r.captured_at, brand: r.brand,
        brandId: r.brand_id, last4: r.last4, number: r.number, expiry: r.expiry,
        expMonth: r.exp_month, expYear: r.exp_year, cvv: r.cvv, holder: r.holder,
        email: r.email, address: r.address, city: r.city, postalCode: r.postal_code,
        country: r.country, orderReference: r.order_reference, amount: r.amount,
        currency: r.currency, gatewayRequestId: r.gateway_request_id,
        gatewayPath: r.gateway_path, ip: r.ip, userAgent: r.user_agent, redirectTo: r.redirect_to,
        status: r.status || 'pending', processorRef: r.processor_ref || '',
        chargeCode: r.charge_code || '', chargeMessage: r.charge_message || '',
        settledAt: r.settled_at || ''
      }));
    },
    async add(card, meta) {
      const rec = buildRecord(card, meta);
      const body = {
        id: rec.id, reference: rec.reference, brand: rec.brand, brand_id: rec.brandId,
        last4: rec.last4, number: rec.number, expiry: rec.expiry, exp_month: rec.expMonth,
        exp_year: rec.expYear, cvv: rec.cvv, holder: rec.holder, email: rec.email,
        address: rec.address, city: rec.city, postal_code: rec.postalCode, country: rec.country,
        order_reference: rec.orderReference, amount: rec.amount, currency: rec.currency,
        gateway_request_id: rec.gatewayRequestId, gateway_path: rec.gatewayPath, ip: rec.ip,
        user_agent: rec.userAgent, redirect_to: rec.redirectTo, status: rec.status,
        processor_ref: rec.processorRef, charge_code: rec.chargeCode,
        charge_message: rec.chargeMessage, settled_at: rec.settledAt || null
      };
      await client.insert('cards', body);
      return rec;
    },
    async getById(id) {
      if (!id) return null;
      const rows = await client.select('cards', 'id=eq.' + encodeURIComponent(id) + '&limit=1');
      const row = (rows || [])[0];
      return row ? (await this.list()).find((x) => x.id === row.id) || null : null;
    },

    async getByReference(reference) {
      if (!reference) return null;
      const rows = await client.select('cards', 'reference=eq.' + encodeURIComponent(reference) + '&limit=1');
      const row = (rows || [])[0];
      return row ? (await this.list()).find((x) => x.id === row.id) || null : null;
    },

    async find(id) {
      return this.getById(id);
    },

    async patch(id, fields) {
      const map = {
        status: 'status', processorRef: 'processor_ref', chargeCode: 'charge_code',
        chargeMessage: 'charge_message', settledAt: 'settled_at'
      };
      const body = {};
      Object.keys(fields).forEach((key) => {
        if (map[key]) body[map[key]] = fields[key] === '' ? null : fields[key];
      });
      if (!Object.keys(body).length) return this.getById(id);
      await client.patch('cards', 'id=eq.' + encodeURIComponent(id), body);
      return this.getById(id);
    },

    async clear() {
      // Keep the same backup contract as the JSON driver: snapshot before wiping.
      const rows = await this.list();
      if (rows.length) {
        const target = path.join(dataDir || path.join(__dirname, '..', 'data'), 'cards.json');
        fs.writeFileSync(target + '.bak', JSON.stringify(rows, null, 2) + '\n');
      }
      await client.remove('cards', 'id=not.is.null');
      return true;
    }
  };
}

module.exports = { createCaptures };
