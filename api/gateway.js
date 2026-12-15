'use strict';

const { route } = require('../lib/handler');
const { config } = require('../lib/runtime');
const { relay } = require('../lib/proxy');

module.exports = route(async (req, res) => {
  const result = await relay(req.body || {}, config);
  res.status(result.ok ? (result.status || 200) : result.status || 502).json(result);
});
