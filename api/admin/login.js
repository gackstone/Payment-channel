'use strict';

const { route, isSecure } = require('../../lib/handler');
const { config, sessions } = require('../../lib/runtime');
const { clientIp } = require('../../lib/util');

module.exports = route(async (req, res) => {
  const ip = clientIp(req);
  const wait = sessions.lockRemaining(ip);
  if (wait) return res.status(429).json({ error: 'Too many attempts', retryAfterMs: wait });

  const body = req.body || {};
  const loggedIn = await sessions.check(String(body.user || ''), String(body.pass || ''));
  if (!loggedIn) {
    sessions.recordFailure(ip);
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  sessions.clearFailures(ip);
  const mustChangePassword = sessions.from(req)?.mustChangePassword || config.adminPass === 'Admin123';
  sessions.setCookie(res, sessions.start(ip), isSecure(req));
  res.json({ ok: true, user: config.adminUser, expiresInMs: config.sessionTtlMs, mustChangePassword });
});
