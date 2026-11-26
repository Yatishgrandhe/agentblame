'use strict';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

class TimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TimeoutError';
  }
}

/** True when retrying the same request might succeed. */
function isRetryable(err) {
  if (err instanceof TimeoutError) return true;
  if (err instanceof HttpError) return err.status >= 500 || err.status === 429;
  return false;
}

/** One-line description for logs. */
function describe(err) {
  if (!err) return 'unknown error';
  if (err instanceof HttpError) return `HTTP ${err.status}: ${err.message}`;
  return err.message || String(err);
}

function wrap(err, context) {
  const out = new Error(`${context}: ${describe(err)}`);
  out.cause = err;
  return out;
}

module.exports = { HttpError, TimeoutError, isRetryable, describe, wrap };
