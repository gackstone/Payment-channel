'use strict';

const { route } = require('../../lib/handler');
const { config, sessions } = require('../../lib/runtime');

module.exports = route(async (req, res) => {
  const session = sessions.from(req);
  if (!session) return res.status(401).json({ error: 'Not signed in' });
  res.json({ ok: true, user: config.adminUser, expiresAt: new Date(session.expiresAt).toISOString() });
});
