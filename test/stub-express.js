'use strict';
/**
 * Minimal express stand-in so server.js can be exercised without npm.
 * Request objects carry a REAL Readable stream so connect-style body parsers
 * (express.json) can consume them exactly as they would in production.
 */
const { Readable } = require('stream');

function mkReq(init) {
  const headers = Object.assign({}, init.headers || {});
  const lower = {};
  Object.keys(headers).forEach(function (k) { lower[k.toLowerCase()] = headers[k]; });
  const req = {
    method: init.method || 'GET', url: init.url || '/', headers: lower,
    socket: { remoteAddress: '10.0.0.1' }, query: {}, params: {},
    secure: false, body: undefined
  };
  const q = req.url.indexOf('?');
  if (q >= 0) {
    req.url.slice(q + 1).split('&').forEach(function (pair) {
      const bits = pair.split('=');
      req.query[decodeURIComponent(bits[0])] = decodeURIComponent(bits[1] || '');
    });
  }
  const raw = init.raw !== undefined
    ? init.raw
    : (init.body === undefined ? '' : JSON.stringify(init.body));
  const stream = Readable.from([raw]);
  stream.method = req.method;
  stream.headers = lower;
  req.readable = stream;
  // connect body-parser attaches listeners on req itself
  req.on = stream.on.bind(stream);
  req.once = stream.once.bind(stream);
  req.pipe = stream.pipe.bind(stream);
  req.resume = stream.resume.bind(stream);
  req.pause = stream.pause.bind(stream);
  req.setEncoding = stream.setEncoding.bind(stream);
  return req;
}

function mkRes() {
  const res = {
    statusCode: 200, headers: {}, payload: undefined, sent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    getHeader(k) { return this.headers[k.toLowerCase()]; },
    status(c) { this.statusCode = c; return this; },
    json(o) { this.payload = o; this.sent = true; return this; },
    send(o) { this.payload = o; this.sent = true; return this; },
    end() { this.sent = true; return this; },
    set(k, v) { if (typeof k === 'object') Object.assign(this.headers, k); else this.setHeader(k, v); return this; },
    type(t) { this.headers['content-type'] = t; return this; },
    append(k, v) {
      const cur = this.headers[k.toLowerCase()];
      this.headers[k.toLowerCase()] = cur ? [].concat(cur, v) : v;
      return this;
    },
    cookie(k, v, o) { return this.append('set-cookie', k + '=' + v); },
    redirect(loc) { this.statusCode = 302; this.headers.location = loc; this.sent = true; return this; },
    sendStatus(c) { this.statusCode = c; this.sent = true; return this; }
  };
  return res;
}

function matchPattern(pattern, url) {
  const parts = pattern.split('/').filter(Boolean);
  const got = url.split('?')[0].split('/').filter(Boolean);
  if (parts.length !== got.length) return null;
  const params = {};
  for (let i = 0; i < parts.length; i++) {
    if (parts[i][0] === ':') params[parts[i].slice(1)] = decodeURIComponent(got[i]);
    else if (parts[i] !== got[i]) return null;
  }
  return params;
}

const expressFactory = function express() {
  const layers = [];
  const app = function (req, res) { app.handle(req, res); };
  app._layers = layers;
  app.use = function (a, b) {
    if (typeof a === 'string') {
      const prefix = a;
      const wrapper = function (req, res, next) {
        if (req.url.indexOf(prefix) !== 0) return next();
        return b(req, res, next);
      };
      wrapper._prefix = prefix;
      layers.push(wrapper);
    } else {
      layers.push(a);
    }
    return app;
  };
  app.handle = async function (req, res) {
    // Express treats the stack as an ordered list: next() resumes at the layer
    // AFTER the one that called it. A cursor carried through the whole run does
    // exactly that, so a passing middleware never re-enters earlier layers.
    let cursor = 0;
    const dispatch = async (startAt) => {
      let i = startAt;
      while (i < layers.length) {
        const layer = layers[i];
        const idx = i;
        i += 1;
        if (layer._prefix && req.url.indexOf(layer._prefix) !== 0) continue;
        if (layer.length === 4) continue;
        let called = false;
        const next = async (err) => {
          if (called) return;
          called = true;
          if (err) return errorHandler(err, req, res);
          cursor = idx + 1;
          return dispatch(cursor);
        };
        try { await layer(req, res, next); } catch (e) { return next(e); }
        return;
      }
      if (res.sent) return;
      return notFound(req, res);
    };
    const errorHandler = async (err, req, res) => {
      const errLayers = layers.filter((l) => l.length === 4);
      for (const layer of errLayers) {
        let moved = false;
        await new Promise((resolve) => {
          layer(err, req, res, (e) => { moved = true; resolve(e); });
          setTimeout(resolve, 50);
        });
        if (res.sent) return;
        if (!moved) return;
      }
      if (!res.sent) { res.statusCode = 500; res.json({ error: 'Server error' }); }
    };
    await dispatch(0);
  };
  app.route = function (method) {
    const m = String(method).toLowerCase();
    return function (pattern, ...handlers) {
      const layer = function (req, res, next) {
        if (m !== 'all' && String(req.method).toLowerCase() !== m) return next();
        const params = matchPattern(pattern, req.url);
        if (!params) return next();
        req.params = params;
        let k = 0;
        const run = async (err) => {
          if (err) return next(err);
          if (res.sent) return;
          if (k >= handlers.length) return next();
          const h = handlers[k++];
          if (h.length === 4) return run();
          try { await h(req, res, run); } catch (e) { run(e); }
        };
        return run();
      };
      layer._route = true;
      layer._method = m;
      layers.push(layer);
      return app;
    };
  };
  function notFound(req, res) { res.status(404).json({ error: 'Not found' }); }
  ['get', 'post', 'put', 'patch', 'delete', 'options'].forEach(function (m) { app[m] = app.route(m); });
  app.all = app.route('all');
  app.listen = function (port, host, cb) { if (cb) cb(); return { close() {} }; };
  app.disable = function () { return app; };
  app.enable = function () { return app; };
  app.set = function () { return app; };
  app.use_settings = function () { return app; };
  app.register = function (fn) { fn(app); return app; };
  return app;
};

expressFactory.__mkReq = mkReq;
expressFactory.__mkRes = mkRes;
module.exports = expressFactory;


/**
 * body-parser compatible json(). Reads the real readable stream, exactly like
 * the connect middleware: collect chunks on req, parse on end.
 */
module.exports.json = function () {
  return function (req, res, next) {
    if (req.body !== undefined) return next();
    const chunks = [];
    req.readable.on('data', function (c) { chunks.push(Buffer.from(c)); });
    req.readable.on('end', function () {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) { req.body = {}; return next(); }
      try { req.body = JSON.parse(raw); } catch (e) {
        res.status(400).json({ error: 'Invalid JSON' });
        return;
      }
      next();
    });
    req.readable.on('error', function (e) { next(e); });
    req.readable.resume();
  };
};
module.exports.text = function () {
  return function (req, res, next) {
    if (req.body !== undefined) return next();
    const chunks = [];
    req.readable.on('data', function (c) { chunks.push(Buffer.from(c)); });
    req.readable.on('end', function () { req.body = Buffer.concat(chunks).toString('utf8'); next(); });
    req.readable.on('error', function (e) { next(e); });
    req.readable.resume();
  };
};
module.exports.raw = module.exports.text;
module.exports.urlencoded = function () {
  return function (req, res, next) {
    if (req.body !== undefined) return next();
    const chunks = [];
    req.readable.on('data', function (c) { chunks.push(Buffer.from(c)); });
    req.readable.on('end', function () {
      const out = {};
      Buffer.concat(chunks).toString('utf8').split('&').filter(Boolean).forEach(function (p) {
        const b = p.split('=');
        out[decodeURIComponent(b[0])] = decodeURIComponent(b[1] || '');
      });
      req.body = out;
      next();
    });
    req.readable.resume();
  };
};
module.exports.static = function () {
  return function (req, res, next) { next(); };
};
