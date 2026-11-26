'use strict';

const ENV_PREFIX = 'APP_';

const FIELD_MAP = {
  APP_HOST: 'host',
  APP_PORT: 'port',
  APP_TIMEOUT: 'timeout',
  APP_RETRIES: 'retries',
  APP_TLS: 'tls',
};

/**
 * Collect overrides from environment variables. Only the names in FIELD_MAP
 * are read; everything else in env is ignored.
 */
function readEnvOverrides(env) {
  const out = {};
  for (const [name, field] of Object.entries(FIELD_MAP)) {
    if (env[name] === undefined || env[name] === '') continue;
    out[field] = env[name];
  }
  return out;
}

function parseBool(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function envPrefix() {
  return ENV_PREFIX;
}

function listOverrides(env) {
  return Object.keys(readEnvOverrides(env));
}

module.exports = {
  readEnvOverrides,
  parseBool,
  envPrefix,
  listOverrides,
  FIELD_MAP,
};
