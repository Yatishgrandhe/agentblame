import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// Bump the version directory whenever the parsers change what they emit.
const CACHE_VERSION = 'v2'; // v2: Bash heredoc writes are now emitted (src/sources/shell.js)

export function cacheDir() {
  const base = process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return join(base, 'agentblame', CACHE_VERSION);
}

/**
 * Parse one transcript, or reuse the events cached for it. A cache entry is
 * valid only while the transcript's size and mtime are unchanged. Entries hold
 * every event in the file, so they do not depend on which repo is being looked
 * at; repo filtering happens later in buildContext.
 */
export function cachedTranscript(file, parse, { cache = true, namespace = '' } = {}) {
  let st;
  try { st = statSync(file); } catch { return []; }
  if (!st.isFile()) return [];
  const abs = resolve(file);
  const dir = cacheDir();
  const entry = join(dir, `${createHash('sha1').update(namespace + abs).digest('hex')}.json`);
  if (cache) {
    const hit = readEntry(entry, abs, st);
    if (hit) return hit;
  }
  let text;
  try { text = readFileSync(abs, 'utf8'); } catch { return []; }
  const events = parse(text, abs);
  if (cache) writeEntry(dir, entry, { path: abs, size: st.size, mtimeMs: st.mtimeMs, events });
  return events;
}

function readEntry(entry, abs, st) {
  try {
    const c = JSON.parse(readFileSync(entry, 'utf8'));
    if (c && c.path === abs && c.size === st.size && c.mtimeMs === st.mtimeMs && Array.isArray(c.events)) return c.events;
  } catch {}
  return null;
}

function writeEntry(dir, entry, data) {
  let tmp = null;
  try {
    mkdirSync(dir, { recursive: true });
    tmp = `${entry}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    writeFileSync(tmp, JSON.stringify(data));
    renameSync(tmp, entry);
  } catch {
    if (tmp) try { unlinkSync(tmp); } catch {}
  }
}
