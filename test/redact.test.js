import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, truncate } from '../src/redact.js';

test('redacts sk- style API keys', () => {
  const out = redact('use key sk-abcdefghijklmnopqrstuvwx please');
  assert.equal(out, 'use key [api-key] please');
});

test('redacts GitHub tokens', () => {
  const out = redact('token ghp_abcdefghijklmnopqrstuvwxyz0123456789');
  assert.ok(out.includes('[github-token]'));
  assert.ok(!out.includes('ghp_abcdef'));
});

test('redacts AWS access key ids', () => {
  assert.ok(redact('AKIAIOSFODNN7EXAMPLE').includes('[aws-key]'));
});

test('redacts email addresses', () => {
  const out = redact('mail jane.doe@example.com now');
  assert.ok(out.includes('[email]'));
  assert.ok(!out.includes('jane.doe'));
});

test('replaces the home-directory user name in paths', () => {
  assert.equal(redact('see /Users/bob/opensource/x.js'), 'see /Users/[user]/opensource/x.js');
  assert.equal(redact('/home/alice/code'), '/home/[user]/code');
});

test('does not mangle a long absolute path into a blob', () => {
  assert.equal(
    redact('read /Users/bob/opensource/agentblame/crates/codecity/src/lib.rs now'),
    'read /Users/[user]/opensource/agentblame/crates/codecity/src/lib.rs now',
  );
  assert.equal(
    redact('/var/folders/Ab/cd/some/really/long/path/that/goes/on/and/on/forever/x.rs'),
    '/var/folders/Ab/cd/some/really/long/path/that/goes/on/and/on/forever/x.rs',
  );
});

test('scrubs the user name from Windows paths', () => {
  assert.equal(redact('open C:\\Users\\bob\\x\\y.txt'), 'open C:\\Users\\[user]\\x\\y.txt');
  assert.equal(redact('open c:/users/bob/x'), 'open c:/users/[user]/x');
});

test('still redacts a real 64-char base64 secret as a blob', () => {
  const secret = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFla';
  assert.equal(redact(`key ${secret} end`), 'key [blob] end');
});

test('redacts npm tokens', () => {
  assert.equal(
    redact('token npm_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8 here'),
    'token [npm-token] here',
  );
});

test('redacts GitLab personal access tokens', () => {
  assert.equal(redact('use glpat-abcdefghij0123456789 now'), 'use [gitlab-token] now');
});

test('redacts Bearer and Basic authorization values', () => {
  assert.equal(
    redact('Authorization: Bearer abcdef1234567890abcdef'),
    'Authorization: Bearer [redacted]',
  );
  assert.equal(redact('Basic dXNlcjpwYXNzd29yZDEyMzQ1'), 'Basic [redacted]');
});

test('redacts quoted secret values in full, including spaces', () => {
  assert.equal(
    redact('{"password": "hunter22", "user": "bob"}'),
    '{"password": "[redacted]", "user": "bob"}',
  );
  assert.equal(redact('"client_secret": "two words here"'), '"client_secret": "[redacted]"');
  assert.equal(redact("api_key: 'abcd efgh'"), "api_key: '[redacted]'");
});

test('unquoted secret assignments are still redacted', () => {
  assert.equal(redact('set password: hunter22 now'), 'set password=[redacted] now');
});

test('redacts a 50-char lowercase and digit secret as a blob', () => {
  const secret = 'abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmn';
  assert.equal(secret.length, 50);
  assert.equal(redact(`key ${secret} end`), 'key [blob] end');
});

test('leaves a normal sentence and a long source path unchanged apart from the user name', () => {
  const sentence = 'please refactor the parser to handle nested groups, then run the tests';
  assert.equal(redact(sentence), sentence);
  assert.equal(
    redact('/Users/bob/opensource/agentblame/crates/codecity/src/lib.rs'),
    '/Users/[user]/opensource/agentblame/crates/codecity/src/lib.rs',
  );
});

test('truncate collapses whitespace and cuts long strings', () => {
  assert.equal(truncate('a   b\n c', 50), 'a b c');
  assert.equal(truncate('x'.repeat(20), 10), 'xxxxxxxxx…');
});
