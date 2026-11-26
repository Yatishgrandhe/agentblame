'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * A small file-backed key/value store. Values are JSON-encoded and kept in
 * memory; every write rewrites the whole file through a temp file and rename.
 */
class Storage {
  constructor(filePath, options = {}) {
    this.filePath = filePath;
    this.cache = null;
    this.pretty = options.pretty ?? false;
  }

  load(cb) {
    if (this.cache) {
      return process.nextTick(cb, null, this.cache);
    }
    fs.readFile(this.filePath, 'utf8', (err, text) => {
      if (err && err.code === 'ENOENT') {
        this.cache = {};
        return cb(null, this.cache);
      }
      if (err) return cb(err);
      try {
        this.cache = text.trim() ? JSON.parse(text) : {};
      } catch (parseErr) {
        return cb(new Error(`corrupt store ${this.filePath}: ${parseErr.message}`));
      }
      cb(null, this.cache);
    });
  }

  save(cb) {
    const tmp = `${this.filePath}.tmp`;
    const body = JSON.stringify(this.cache, null, this.pretty ? 2 : 0);
    fs.mkdir(path.dirname(this.filePath), { recursive: true }, (mkErr) => {
      if (mkErr) return cb(mkErr);
      fs.writeFile(tmp, body, (writeErr) => {
        if (writeErr) return cb(writeErr);
        fs.rename(tmp, this.filePath, cb);
      });
    });
  }

  get(key, cb) {
    this.load((err, data) => {
      if (err) return cb(err);
      cb(null, Object.prototype.hasOwnProperty.call(data, key) ? data[key] : undefined);
    });
  }

  set(key, value, cb) {
    this.load((err, data) => {
      if (err) return cb(err);
      data[key] = value;
      this.save((saveErr) => cb(saveErr || null));
    });
  }

  remove(key, cb) {
    this.load((err, data) => {
      if (err) return cb(err);
      const existed = Object.prototype.hasOwnProperty.call(data, key);
      delete data[key];
      this.save((saveErr) => cb(saveErr || null, existed));
    });
  }

  keys(cb) {
    this.load((err, data) => {
      if (err) return cb(err);
      cb(null, Object.keys(data).sort());
    });
  }

  clear(cb) {
    this.cache = {};
    this.save(cb);
  }

  size(cb) {
    this.keys((err, list) => {
      if (err) return cb(err);
      cb(null, list.length);
    });
  }
}

/** Open a store and call back with it once the file is loaded. */
function open(filePath, options, cb) {
  if (typeof options === 'function') {
    cb = options;
    options = {};
  }
  const store = new Storage(filePath, options);
  store.load((err) => (err ? cb(err) : cb(null, store)));
}

/** Copy every key from one store into another, callback style. */
function copyAll(from, to, cb) {
  from.keys((err, keys) => {
    if (err) return cb(err);
    let i = 0;
    const next = () => {
      if (i >= keys.length) return cb(null, keys.length);
      const key = keys[i++];
      from.get(key, (gErr, value) => {
        if (gErr) return cb(gErr);
        to.set(key, value, (sErr) => (sErr ? cb(sErr) : next()));
      });
    };
    next();
  });
}

module.exports = { Storage, open, copyAll };
