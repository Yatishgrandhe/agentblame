import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedTranscript, readLinesSync } from '../src/cache.js';
import { encodeProjectDir, loadClaudeEvents } from '../src/sources/claude.js';

const line = (o) => JSON.stringify(o);
const TS = '2026-01-10T10:00:00.000Z';

function transcriptText(prompt) {
  return [
    line({ type: 'user', timestamp: TS, sessionId: 's1', message: { role: 'user', content: prompt } }),
    line({
      type: 'assistant', timestamp: TS, sessionId: 's1',
      message: { role: 'assistant', model: 'claude-opus-4-1-20250805', content: [{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: '/repo/c.js', content: 'export const c = 1;\n' } }] },
    }),
    line({
      type: 'user', timestamp: TS, sessionId: 's1',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w1', content: 'ok' }] },
      toolUseResult: { type: 'create', filePath: '/repo/c.js', content: 'export const c = 1;\n' },
    }),
  ].join('\n');
}

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'ab-cache-'));
  const xdg = join(base, 'xdg');
  const claudeDir = join(base, 'projects');
  const root = join(base, 'repo');
  const projDir = join(claudeDir, encodeProjectDir(root));
  mkdirSync(projDir, { recursive: true });
  const file = join(projDir, 'session.jsonl');
  writeFileSync(file, transcriptText('hello from transcript'));
  return { base, xdg, claudeDir, root, file, cacheDir: join(xdg, 'agentblame', 'v3') };
}

function withXdg(xdg, fn) {
  const prev = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = xdg;
  try { return fn(); } finally {
    if (prev === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prev;
  }
}

/** Rewrite the single cache entry's stored prompt, keeping size and mtime of the transcript intact. */
function tamperCache(cacheDir, prompt) {
  const [entry] = readdirSync(cacheDir).filter((f) => f.endsWith('.json'));
  const p = join(cacheDir, entry);
  const data = JSON.parse(readFileSync(p, 'utf8'));
  for (const ev of data.events) ev.prompt = prompt;
  writeFileSync(p, JSON.stringify(data));
}

test('a second load is served from the cache and a changed transcript invalidates it', () => {
  const fx = setup();
  try {
    withXdg(fx.xdg, () => {
      const first = loadClaudeEvents(fx.claudeDir, { root: fx.root });
      assert.equal(first.length, 1);
      assert.equal(first[0].prompt, 'hello from transcript');
      assert.equal(readdirSync(fx.cacheDir).filter((f) => f.endsWith('.json')).length, 1, 'cache file written');

      // Same size and mtime, different stored content: a cache hit returns the stored copy.
      tamperCache(fx.cacheDir, 'served from cache');
      const second = loadClaudeEvents(fx.claudeDir, { root: fx.root });
      assert.equal(second[0].prompt, 'served from cache');

      // Changing the transcript's mtime invalidates the entry and re-parses.
      const later = new Date(Date.now() + 60_000);
      utimesSync(fx.file, later, later);
      const third = loadClaudeEvents(fx.claudeDir, { root: fx.root });
      assert.equal(third[0].prompt, 'hello from transcript');
    });
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('a changed file size invalidates the cache even with the same mtime', () => {
  const fx = setup();
  try {
    withXdg(fx.xdg, () => {
      loadClaudeEvents(fx.claudeDir, { root: fx.root });
      tamperCache(fx.cacheDir, 'stale');
      const { mtime } = statSync(fx.file);
      writeFileSync(fx.file, transcriptText('a different prompt, longer than before'));
      utimesSync(fx.file, mtime, mtime);
      const evs = loadClaudeEvents(fx.claudeDir, { root: fx.root });
      assert.equal(evs[0].prompt, 'a different prompt, longer than before');
    });
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('cache: false neither reads nor writes the cache', () => {
  const fx = setup();
  try {
    withXdg(fx.xdg, () => {
      const evs = loadClaudeEvents(fx.claudeDir, { root: fx.root, cache: false });
      assert.equal(evs[0].prompt, 'hello from transcript');
      let exists = true;
      try { readdirSync(fx.cacheDir); } catch { exists = false; }
      assert.equal(exists, false, 'no cache directory created');
    });
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('discovery skips unrelated project dirs unless deep is set', () => {
  const fx = setup();
  try {
    withXdg(fx.xdg, () => {
      const other = join(fx.claudeDir, '-somewhere-else-entirely');
      mkdirSync(other, { recursive: true });
      writeFileSync(join(other, 'x.jsonl'), transcriptText('unrelated prompt'));
      const scoped = loadClaudeEvents(fx.claudeDir, { root: fx.root, cache: false });
      assert.deepEqual(scoped.map((e) => e.prompt), ['hello from transcript']);
      const deep = loadClaudeEvents(fx.claudeDir, { root: fx.root, deep: true, cache: false });
      assert.equal(deep.length, 2);
    });
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

function withEnv(name, value, fn) {
  const prev = process.env[name];
  process.env[name] = value;
  try { return fn(); } finally { if (prev === undefined) delete process.env[name]; else process.env[name] = prev; }
}

/** Run fn while collecting what is written to stderr. */
function captureStderr(fn) {
  const written = [];
  const real = process.stderr.write;
  process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
  try { fn(); } finally { process.stderr.write = real; }
  return written.join('');
}

test('readLinesSync yields exactly the lines of text.split("\\n"), whatever the chunk size and multi-byte characters', () => {
  const base = mkdtempSync(join(tmpdir(), 'ab-lines-'));
  try {
    const text = ['alpha', '', 'héllo wörld ✓', '日本語のテキスト', 'x'.repeat(50), 'last without newline'].join('\n');
    const file = join(base, 'l.txt');
    writeFileSync(file, text);
    for (const chunk of [1, 2, 3, 5, 7, 64, 1 << 20]) assert.deepEqual([...readLinesSync(file, chunk)], text.split('\n'), `chunk ${chunk}`);
    writeFileSync(file, text + '\n');
    assert.deepEqual([...readLinesSync(file, 4)], text.split('\n'), 'a final newline adds no empty line');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('a transcript over the size limit is streamed, and gives the same events as reading it whole', () => {
  const fx = setup();
  try {
    withXdg(fx.xdg, () => {
      const whole = loadClaudeEvents(fx.claudeDir, { root: fx.root, cache: false });
      const streamed = withEnv('AGENTBLAME_MAX_READ_BYTES', '10', () => loadClaudeEvents(fx.claudeDir, { root: fx.root, cache: false }));
      assert.equal(streamed.length, 1);
      assert.deepEqual(streamed, whole);
    });
  } finally { rmSync(fx.base, { recursive: true, force: true }); }
});

test('a transcript that cannot be read is reported on stderr, once, and skipped', { skip: process.getuid?.() === 0 }, () => {
  const fx = setup();
  try {
    withXdg(fx.xdg, () => {
      chmodSync(fx.file, 0o000);
      const err = captureStderr(() => {
        assert.deepEqual(loadClaudeEvents(fx.claudeDir, { root: fx.root, cache: false }), []);
        loadClaudeEvents(fx.claudeDir, { root: fx.root, cache: false });
      });
      assert.equal(err.split('agentblame: skipped').length - 1, 1, err);
      assert.ok(err.includes(fx.file));
    });
  } finally {
    chmodSync(fx.file, 0o644);
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('a too-big transcript for a loader with no line parser warns instead of vanishing silently', () => {
  const base = mkdtempSync(join(tmpdir(), 'ab-big-'));
  try {
    const file = join(base, 'big.jsonl');
    writeFileSync(file, 'x'.repeat(100));
    // The loader's own parse throws, as readFileSync does on a string over the engine limit.
    const err = captureStderr(() => {
      const out = cachedTranscript(file, () => { throw new RangeError('Invalid string length'); }, { cache: false });
      assert.deepEqual(out, []);
    });
    assert.match(err, /agentblame: skipped .*big\.jsonl: Invalid string length/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
