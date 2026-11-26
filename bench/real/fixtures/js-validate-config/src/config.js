'use strict';

const { readEnvOverrides } = require('./env');

const DEFAULTS = {
  host: 'localhost',
  port: 8080,
  timeout: 3000,
  retries: 2,
  tls: false,
};

const KNOWN_KEYS = Object.keys(DEFAULTS);

/**
 * Parse a config object or a JSON string into a normalized config.
 * Unknown keys are dropped with a warning so typos do not silently pass.
 */
function parseConfig(input, options = {}) {
  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch (err) {
      throw new Error(`config is not valid JSON: ${err.message}`);
    }
  }
  if (raw == null || typeof raw !== 'object') {
    raw = {};
  }

  const merged = { ...DEFAULTS };
  for (const key of Object.keys(raw)) {
    if (!KNOWN_KEYS.includes(key)) {
      if (options.warn) options.warn(`unknown config key: ${key}`);
      continue;
    }
    merged[key] = raw[key];
  }

  const env = readEnvOverrides(options.env || process.env);
  Object.assign(merged, env);

  merged.host = String(merged.host).trim();
  merged.port = Number(merged.port);
  merged.timeout = Number(merged.timeout);
  merged.retries = Math.max(0, Math.floor(Number(merged.retries) || 0));
  merged.tls = Boolean(merged.tls);
  return merged;
}

/** Return a copy of the config with secret-looking fields masked, safe for logs. */
function redact(config) {
  const copy = { ...config };
  for (const k of Object.keys(copy)) {
    if (/pass|secret|token/i.test(k)) copy[k] = '***';
  }
  return copy;
}

function describeConfig(config) {
  const scheme = config.tls ? 'https' : 'http';
  return `${scheme}://${config.host}:${config.port} (timeout ${config.timeout}ms, retries ${config.retries})`;
}

function mergeDefaults(partial) {
  return { ...DEFAULTS, ...partial };
}

function loadConfigFile(fs, path, options) {
  if (!fs.existsSync(path)) {
    return { ...DEFAULTS };
  }
  const text = fs.readFileSync(path, 'utf8');
  return parseConfig(text, options);
}

module.exports = {
  DEFAULTS,
  parseConfig,
  redact,
  describeConfig,
  mergeDefaults,
  loadConfigFile,
};
