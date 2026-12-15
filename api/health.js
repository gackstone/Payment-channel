'use strict';

const { route } = require('../lib/handler');

module.exports = route(async (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: Math.round(process.uptime() * 1000) / 1000,
    chargeProvider: process.env.CHARGE_PROVIDER || 'none'
  });
});
