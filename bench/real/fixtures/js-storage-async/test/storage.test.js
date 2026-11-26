'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Storage, open, copyAll } = require('../src/storage');

function tmpFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-test-'));
  return path.join(dir, name);
}

test('set then get returns the stored value', (t, done) => {
  const store = new Storage(tmpFile('a.json'));
  store.set('user', { id: 7 }, (err) => {
    assert.equal(err, null);
    store.get('user', (err2, value) => {
      assert.equal(err2, null);
      assert.deepEqual(value, { id: 7 });
      done();
    });
  });
});

test('missing keys return undefined', (t, done) => {
  const store = new Storage(tmpFile('b.json'));
  store.get('nope', (err, value) => {
    assert.equal(err, null);
    assert.equal(value, undefined);
    done();
  });
});

test('remove reports whether the key existed', (t, done) => {
  const store = new Storage(tmpFile('c.json'));
  store.set('x', 1, () => {
    store.remove('x', (err, existed) => {
      assert.equal(err, null);
      assert.equal(existed, true);
      done();
    });
  });
});

test('keys are sorted', (t, done) => {
  const store = new Storage(tmpFile('d.json'));
  store.set('b', 1, () => store.set('a', 2, () => {
    store.keys((err, list) => {
      assert.deepEqual(list, ['a', 'b']);
      done();
    });
  }));
});

test('open loads an existing file', (t, done) => {
  const file = tmpFile('e.json');
  fs.writeFileSync(file, '{"k":"v"}');
  open(file, (err, store) => {
    assert.equal(err, null);
    store.get('k', (e2, v) => {
      assert.equal(v, 'v');
      done();
    });
  });
});

test('copyAll moves every key', (t, done) => {
  const from = new Storage(tmpFile('f.json'));
  const to = new Storage(tmpFile('g.json'));
  from.set('one', 1, () => from.set('two', 2, () => {
    copyAll(from, to, (err, n) => {
      assert.equal(err, null);
      assert.equal(n, 2);
      done();
    });
  }));
});
