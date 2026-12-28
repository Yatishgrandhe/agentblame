import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildContext } from '../src/attribute.js';
import { blame, blameAsync, mapOrdered } from '../src/git.js';
import { repoStats } from '../src/commands/stats.js';

const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'agentblame-async-'));
  dirs.push(dir);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.test', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.test' };
  const git = (args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' });
  git(['init', '-q']);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'init']);
  return dir;
}

test('blameAsync returns exactly what blame returns, and null for a file git cannot blame', async () => {
  const dir = repo({ 'src/a.js': 'const a = 1;\nconst b = 2;\n', 'src/z.js': 'export const z = 3;\n' });
  assert.deepEqual(await blameAsync(dir, 'src/a.js'), blame(dir, 'src/a.js'));
  assert.equal(await blameAsync(dir, 'src/nope.js'), null);
  assert.equal(blame(dir, 'src/nope.js'), null);
});

test('mapOrdered yields in input order, never runs more than `concurrency` at once, and holds at most `window` unconsumed', async () => {
  const items = Array.from({ length: 40 }, (_, i) => i);
  let running = 0;
  let maxRunning = 0;
  let started = 0;
  let consumedSoFar = 0;
  let maxHeld = 0;
  const out = [];
  for await (const v of mapOrdered(items, async (x) => {
    running++; started++; maxRunning = Math.max(maxRunning, running);
    await new Promise((r) => setTimeout(r, (x * 7) % 5));
    running--;
    return x * 2;
  }, { concurrency: 3, window: 8 })) {
    out.push(v);
    consumedSoFar = out.length;
    maxHeld = Math.max(maxHeld, started - consumedSoFar);
  }
  assert.deepEqual(out, items.map((x) => x * 2));
  assert.ok(maxRunning <= 3, `ran ${maxRunning} at once`);
  assert.ok(maxHeld <= 8, `held ${maxHeld}`);
});

test('mapOrdered propagates a failure of one item to the consumer', async () => {
  const seen = [];
  await assert.rejects(async () => {
    for await (const v of mapOrdered([1, 2, 3, 4], async (x) => { if (x === 3) throw new Error('boom'); return x; }, { concurrency: 2, window: 4 })) seen.push(v);
  }, /boom/);
  assert.deepEqual(seen, [1, 2]);
});

test('repoStats attributes files in listing order, once each, and reports each to onFile in that order', async () => {
  const dir = repo({ 'src/b.js': 'const bee = makeBee();\n', 'src/a.js': 'const ay = makeAy();\n', 'src/c.js': 'const cee = 3;\n' });
  const ctx = buildContext(dir, []);
  const seen = [];
  const st = await repoStats(ctx, [], { onFile: (rel) => seen.push(rel) });
  assert.deepEqual(seen, st.files.map((f) => f.file));
  assert.deepEqual(seen, ['src/a.js', 'src/b.js', 'src/c.js']);
});

test('buildMapData fills events in ranked-file order, and each file row points into that list', async () => {
  const { buildMapData } = await import('../src/commands/map.js');
  const dir = repo({ 'src/x.js': 'export const alpha = computeAlpha();\nexport const beta = computeBeta();\n', 'src/y.js': 'export const gamma = computeGamma();\n' });
  const T = Date.parse('2026-01-10T10:00:00Z');
  const ev = (rel, text, ts, idx) => ({ idx, source: 'claude', sessionId: `s${idx}`, ts, model: 'claude-opus-4-1', prompt: `p${idx}`, file: join(dir, rel), rel, tool: 'Edit', verified: true, added: [{ text, block: 0, pos: 0 }] });
  // y.js has the older event, so x.js (more agent lines) must rank first and own events[0].
  const ctx = buildContext(dir, [
    ev('src/y.js', 'export const gamma = computeGamma();', T, 0),
    ev('src/x.js', 'export const alpha = computeAlpha();', T + 1000, 1),
    ev('src/x.js', 'export const beta = computeBeta();', T + 2000, 2),
  ]);
  const data = await buildMapData(ctx, { noPrompts: true });
  assert.deepEqual(data.files.map((f) => f.f), ['src/x.js', 'src/y.js']);
  assert.equal(data.events.length, 3);
  assert.deepEqual(data.files[0].e, [0, 1]);
  assert.deepEqual(data.files[1].e, [2]);
  assert.equal(data.files[0].k, 'aa');
  assert.deepEqual(data.files[0].t, ['export const alpha = computeAlpha();', 'export const beta = computeBeta();']);
});
