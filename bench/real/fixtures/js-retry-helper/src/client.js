'use strict';

const { HttpError, TimeoutError } = require('./errors');

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_RETRIES = 3;
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoff(attempt) {
  const base = 100 * 2 ** (attempt - 1);
  const jitter = Math.floor(Math.random() * 50);
  return Math.min(base + jitter, 2000);
}

class HttpClient {
  constructor(options = {}) {
    this.baseUrl = options.baseUrl || 'http://localhost:8080';
    this.timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
    this.retries = options.retries ?? DEFAULT_RETRIES;
    this.fetchImpl = options.fetch || globalThis.fetch;
    this.headers = { accept: 'application/json', ...(options.headers || {}) };
  }

  async get(path, query = {}) {
    const url = new URL(path, this.baseUrl);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    let attempt = 0;
    for (;;) {
      attempt++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(url.toString(), {
          method: 'GET',
          headers: this.headers,
          signal: controller.signal,
        });
        if (!res.ok) {
          const err = new HttpError(res.status, `GET ${path} failed`);
          if (RETRY_STATUSES.has(res.status) && attempt <= this.retries) {
            await sleep(backoff(attempt));
            continue;
          }
          throw err;
        }
        return await res.json();
      } catch (err) {
        if (err.name === 'AbortError') {
          if (attempt <= this.retries) {
            await sleep(backoff(attempt));
            continue;
          }
          throw new TimeoutError(`GET ${path} timed out`);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  async post(path, body) {
    const url = new URL(path, this.baseUrl);
    let attempt = 0;
    for (;;) {
      attempt++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(url.toString(), {
          method: 'POST',
          headers: { ...this.headers, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!res.ok) {
          const err = new HttpError(res.status, `POST ${path} failed`);
          if (RETRY_STATUSES.has(res.status) && attempt <= this.retries) {
            await sleep(backoff(attempt));
            continue;
          }
          throw err;
        }
        return await res.json();
      } catch (err) {
        if (err.name === 'AbortError') {
          if (attempt <= this.retries) {
            await sleep(backoff(attempt));
            continue;
          }
          throw new TimeoutError(`POST ${path} timed out`);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
  }
}

module.exports = { HttpClient, sleep, backoff, RETRY_STATUSES };
