'use strict';

const { route, isSecure } = require('../lib/handler');
const { config } = require('../lib/runtime');
const { ALLOWED_HOSTS } = require('../lib/proxy');
const { clientIp } = require('../lib/util');
const charge = require('../lib/charge');

module.exports = route(async (req, res) => {
  let ip = '';
  try { ip = clientIp(req); } catch { ip = ''; }
  res.json({
    brand: config.brandName,
    merchant: config.merchantName,
    descriptor: config.descriptor,
    order: { ...config.order },
    transport: isSecure(req) ? 'tls' : 'cleartext',
    relayHosts: ALLOWED_HOSTS.length,
    store: config.supabase ? 'supabase' : 'json',
    chargeAmount: config.order.amount,
    charge: charge.describe(config.chargeProvider, config),
    ipMode: config.ipMode
  });
});
