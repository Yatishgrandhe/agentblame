import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// Bump the version directory whenever the parsers change what they emit.
// v2: Bash heredoc writes are now emitted (src/sources/shell.js)
// v3: Claude 2.1.3xx logs: compaction summaries and queued prompts, subagent links, trusted diffs only
const CACHE_VERSION = 'v3';

// A string longer than about 512 MB cannot be built in Node, and a big one costs twice its size in memory
// when the log has non-Latin text. Past this size a transcript is read line by line instead.
const MAX_READ_BYTES = 256 * 1024 * 1024;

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
export function cachedTranscript(file, parse, { cache = true, namespace = '', parseLines } = {}) {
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
  const limit = Number(process.env.AGENTBLAME_MAX_READ_BYTES) || MAX_READ_BYTES;
  let events;
  try {
    // `parseLines` takes the transcript as an iterable of lines; without it a big file can only be read whole.
    if (st.size > limit && parseLines) events = parseLines(readLinesSync(abs), abs);
    else events = parse(readFileSync(abs, 'utf8'), abs);
  } catch (e) {
    warnOnce(abs, e);
    return [];
  }
  if (cache) writeEntry(dir, entry, { path: abs, size: st.size, mtimeMs: st.mtimeMs, events });
  return events;
}

/** Yield a file's lines without holding the file in memory. Splits on the byte 0x0A, so no character is cut. */
export function* readLinesSync(file, chunkBytes = 8 * 1024 * 1024) {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(chunkBytes);
    let carry = []; // pieces of a line that continues in the next chunk
    for (;;) {
      const n = readSync(fd, buf, 0, chunkBytes, null);
      if (n === 0) break;
      let start = 0;
      for (;;) {
        const nl = buf.indexOf(0x0a, start);
        if (nl === -1 || nl >= n) break; // an index past n is stale data from an earlier chunk
        const piece = buf.subarray(start, nl);
        if (carry.length) { carry.push(Buffer.from(piece)); yield Buffer.concat(carry).toString('utf8'); carry = []; }
        else yield piece.toString('utf8');
        start = nl + 1;
      }
      if (start < n) carry.push(Buffer.from(buf.subarray(start, n))); // copy: buf is reused
    }
    if (carry.length) yield Buffer.concat(carry).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

const warned = new Set();
/** A transcript we cannot read must not vanish silently: the person would see fewer agent lines and not know why. */
function warnOnce(file, err) {
  if (warned.has(file)) return;
  warned.add(file);
  process.stderr.write(`agentblame: skipped ${file}: ${err?.message || err}\n`);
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
