'use strict';

/**
 * Local development server ONLY. Vercel never runs this file; on Vercel the
 * static files at the project root are served by the CDN and everything under
 * /api is its own serverless function.
 *
 * This exists so `npm start` keeps working on a laptop: it serves the same
 * static files and dispatches /api/* to the very same handler modules Vercel
 * calls, so a route that works here is a route that works there.
 */

const fs = require('fs');
const http = require('http');
const path = require('path');
const config = require('./config');

const ROOT = __dirname;
const API = path.join(ROOT, 'api');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

// Static files that are published. Anything else at the root is source code.
const STATIC = new Set(['index.html', 'admin.html', '404.html', 'cards.js', 'form.js', 'styles.css']);

function sendFile(res, file, code) {
  fs.readFile(file, (err, body) => {
    if (err) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(fs.readFileSync(path.join(ROOT, '404.html')));
    }
    res.statusCode = code || 200;
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    res.end(body);
  });
}

/**
 * Resolves /api/a/b to a handler file the way Vercel's router does: a literal
 * segment wins, then a [param] directory. Returns { file, params } or null.
 */
function resolveApi(segments) {
  function walk(dir, index, params) {
    if (index === segments.length) {
      const direct = path.join(dir, 'index.js');
      if (fs.existsSync(direct)) return { file: direct, params };
      return null;
    }
    const segment = segments[index];
    if (/^[\w.-]+$/.test(segment)) {
      const literal = path.join(dir, segment);
      if (fs.existsSync(literal) && fs.statSync(literal).isDirectory()) {
        const found = walk(literal, index + 1, params);
        if (found) return found;
      }
      const file = literal + '.js';
      if (fs.existsSync(file) && index === segments.length - 1) return { file, params };
    }
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const m = /^\[(\w+)\]$/.exec(entry.name);
      if (!m) continue;
      const next = Object.assign({}, params, { [m[1]]: segment });
      const found = walk(path.join(dir, entry.name), index + 1, next);
      if (found) return found;
    }
    return null;
  }
  return walk(API, 0, {});
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = decodeURIComponent(url.pathname);

  if (pathname.startsWith('/api/')) {
    const hit = resolveApi(pathname.slice(5).split('/').filter(Boolean));
    if (!hit) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify({ error: 'Unknown endpoint' }));
    }
    req.query = Object.fromEntries(url.searchParams);
    req.params = hit.params;
    delete require.cache[hit.file];
    let handler;
    try { handler = require(hit.file); } catch (err) {
      console.error(err);
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify({ errors: { form: 'Handler failed to load' } }));
    }
    return handler(req, res);
  }

  if (pathname === '/admin') return sendFile(res, path.join(ROOT, 'admin.html'));
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (STATIC.has(name)) return sendFile(res, path.join(ROOT, name));
  return sendFile(res, path.join(ROOT, name));
});

server.listen(config.port, config.host, () => {
  console.log('Local dev server on http://localhost:' + config.port);
  console.log('Store: ' + (config.supabase ? 'supabase' : 'local JSON files in data/'));
});
