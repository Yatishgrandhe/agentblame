'use strict';

const http = require('node:http');
const { now, parseIntOr, clamp } = require('./util');

const DEFAULT_PORT = 3000;

class Router {
  constructor() {
    this.routes = new Map();
  }

  add(method, path, handler) {
    this.routes.set(`${method} ${path}`, handler);
    return this;
  }

  match(method, path) {
    return this.routes.get(`${method} ${path}`) || null;
  }
}

function jsonResponse(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function createServer(options = {}) {
  const router = options.router || new Router();
  const started = now();

  router.add('GET', '/health', (req, res) => {
    jsonResponse(res, 200, { ok: true, uptimeMs: now() - started });
  });

  router.add('GET', '/items', (req, res, url) => {
    const limit = clamp(parseIntOr(url.searchParams.get('limit'), 20), 1, 100);
    const items = (options.items || []).slice(0, limit);
    jsonResponse(res, 200, { items, limit });
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const handler = router.match(req.method, url.pathname);
    if (!handler) {
      jsonResponse(res, 404, { error: 'not found' });
      return;
    }
    try {
      handler(req, res, url);
    } catch (err) {
      jsonResponse(res, 500, { error: err.message });
    }
  });
  return { server, router };
}

function listen(options = {}) {
  const { server } = createServer(options);
  const port = options.port ?? DEFAULT_PORT;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => resolve(server));
  });
}

module.exports = { Router, createServer, listen, jsonResponse };
