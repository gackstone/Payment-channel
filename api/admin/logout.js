'use strict';

const { route } = require('../../lib/handler');
const { sessions } = require('../../lib/runtime');

module.exports = route(async (req, res) => {
  const session = sessions.from(req);
  if (session) sessions.destroy(session.id);
  sessions.clearCookie(res);
  res.json({ ok: true });
});
