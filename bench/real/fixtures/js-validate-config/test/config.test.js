'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseConfig, redact, describeConfig, DEFAULTS } = require('../src/config');

test('defaults are used when input is empty', () => {
  const cfg = parseConfig({}, { env: {} });
  assert.equal(cfg.host, DEFAULTS.host);
  assert.equal(cfg.port, DEFAULTS.port);
});

test('JSON strings are parsed', () => {
  const cfg = parseConfig('{"host":"example.com","port":9000}', { env: {} });
  assert.equal(cfg.host, 'example.com');
  assert.equal(cfg.port, 9000);
});

test('unknown keys are reported and dropped', () => {
  const seen = [];
  const cfg = parseConfig({ hots: 'typo' }, { env: {}, warn: (m) => seen.push(m) });
  assert.equal(seen.length, 1);
  assert.equal(cfg.hots, undefined);
});

test('env overrides win over the input', () => {
  const cfg = parseConfig({ port: 1000 }, { env: { APP_PORT: '2000' } });
  assert.equal(cfg.port, 2000);
});

test('retries never go negative', () => {
  const cfg = parseConfig({ retries: -4 }, { env: {} });
  assert.equal(cfg.retries, 0);
});

test('redact hides secret-looking keys', () => {
  const out = redact({ host: 'a', apiToken: 'xyz', password: 'p' });
  assert.equal(out.apiToken, '***');
  assert.equal(out.password, '***');
  assert.equal(out.host, 'a');
});

test('describeConfig formats the url', () => {
  const text = describeConfig({ host: 'h', port: 1, timeout: 5, retries: 0, tls: true });
  assert.match(text, /^https:\/\/h:1/);
});

test('invalid JSON is rejected', () => {
  assert.throws(() => parseConfig('{not json', { env: {} }), /not valid JSON/);
});
