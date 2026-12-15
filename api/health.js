'use strict';

const { route } = require('../lib/handler');
const { config, captures } = require('../lib/runtime');

module.exports = route(async (req, res) => {
  const storageBackend = config.supabase ? 'supabase' : 'json file';
  const encryptionActive = typeof ENCRYPTION_KEY !== 'undefined';
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: Math.round(process.uptime() * 1000) / 1000,
    chargeProvider: process.env.CHARGE_PROVIDER || 'none',
    storageBackend,
    encryptionActive
  });
});
