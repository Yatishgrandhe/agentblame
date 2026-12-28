import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attributeFile, buildContext, fuzzyMatch, relPathFor, summarize } from '../src/attribute.js';
import { normalizeLine, similarity } from '../src/normalize.js';

const T0 = Date.parse('2026-01-10T10:00:00Z');
const HOUR = 60 * 60 * 1000;

const ev = (file, texts, extra = {}) => ({
  source: 'claude', sessionId: 's1', ts: T0, model: 'claude-opus-4-1-20250805', prompt: 'make it work',
  file, tool: 'Edit', verified: true, added: texts.map((text, i) => ({ text, block: 0, pos: i })), ...extra,
});
const blameAt = (t) => ({ commit: 'a'.repeat(40), authorTime: t, committerTime: t, author: 'me', uncommitted: false });
const blameAll = (n, t) => Array.from({ length: n }, () => blameAt(t));
const kinds = (res) => res.map((r) => r.kind);

test('relPathFor maps absolute paths inside the root to repo-relative paths', () => {
  assert.equal(relPathFor('/repo/src/a.js', '/repo'), 'src/a.js');
});

test('relPathFor returns null outside the root', () => {
  assert.equal(relPathFor('/elsewhere/a.js', '/repo'), null);
  assert.equal(relPathFor('/repo2/a.js', '/repo'), null);
});

test('relPathFor strips .claude/worktrees/<name>/ so worktree edits map to the repo file', () => {
  assert.equal(relPathFor('/repo/.claude/worktrees/feat/x/y.js', '/repo'), 'x/y.js');
  assert.equal(relPathFor('/repo/.codex/worktrees/feat/x.js', '/repo'), 'x.js');
});

test('relPathFor ignores a /private prefix on either side', () => {
  assert.equal(relPathFor('/private/Users/me/repo/a.js', '/Users/me/repo'), 'a.js');
  assert.equal(relPathFor('/Users/me/repo/a.js', '/private/Users/me/repo'), 'a.js');
});

test('an exact match from an agent edit is attributed as agent', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', ['export const x = compute(1);'])]);
  const [r] = attributeFile(ctx, 'src/a.js', { content: 'export const x = compute(1);\n', blameLines: blameAll(1, T0 + 60000) });
  assert.equal(r.kind, 'agent');
  assert.equal(r.match, 'exact');
  assert.equal(r.confidence, 'high');
  assert.equal(r.event.prompt, 'make it work');
});

test('the same line reformatted is still agent, with a normalized match', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', ['export const x = compute(1);'])]);
  const [r] = attributeFile(ctx, 'src/a.js', { content: '        export  const x=compute(1);\n', blameLines: blameAll(1, T0 + 60000) });
  assert.equal(r.kind, 'agent');
  assert.equal(r.match, 'normalized');
  assert.equal(r.confidence, 'high');
});

test('a line committed before the agent edit is not attributed to it', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', ['export const x = compute(1);'])]);
  const [r] = attributeFile(ctx, 'src/a.js', { content: 'export const x = compute(1);\n', blameLines: blameAll(1, T0 - 3 * HOUR) });
  assert.notEqual(r.kind, 'agent');
  assert.equal(r.kind, 'unknown');
});

test('a line committed within the clock-skew slack before the edit still counts', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', ['export const x = compute(1);'])]);
  const [r] = attributeFile(ctx, 'src/a.js', { content: 'export const x = compute(1);\n', blameLines: blameAll(1, T0 - 60000) });
  assert.equal(r.kind, 'agent');
});

test('a line written after coverage with no agent match is human', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', ['export const x = compute(1);'])]);
  const [r] = attributeFile(ctx, 'src/a.js', { content: 'const brandNew = makeSomethingElse();\n', blameLines: blameAll(1, T0 + HOUR) });
  assert.equal(r.kind, 'human');
});

test('a line older than transcript coverage is unknown, not human', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', ['export const x = compute(1);'])]);
  const [r] = attributeFile(ctx, 'src/a.js', { content: 'const legacy = readOld(path);\n', blameLines: blameAll(1, T0 - 48 * HOUR) });
  assert.equal(r.kind, 'unknown');
});

test('a lightly edited agent line is modified (agent, then human-edited)', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', ['const total = computeTotal(items);'])]);
  const [r] = attributeFile(ctx, 'src/a.js', { content: 'const total = computeTotal(items, tax);\n', blameLines: blameAll(1, T0 + HOUR) });
  assert.equal(r.kind, 'modified');
  assert.equal(r.match, 'fuzzy');
  assert.ok(r.similarity >= 0.72, `similarity ${r.similarity}`);
  assert.equal(r.original, 'const total = computeTotal(items);');
});

test('a single generic line matching an agent line in another file is not attributed', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/b.js', ['return result;'])]);
  const [r] = attributeFile(ctx, 'src/a.js', { content: 'return result;\n', blameLines: blameAll(1, T0 + HOUR) });
  assert.notEqual(r.kind, 'agent');
  assert.equal(r.kind, 'human');
});

test('a 3-line block moved from another file is attributed as moved', () => {
  const block = ['const alpha = computeAlpha(input);', 'const beta = computeBeta(alpha);', 'return alpha + beta;'];
  const ctx = buildContext('/repo', [ev('/repo/src/b.js', block)]);
  const content = ['import x from "y";', ...block, 'export default alpha;'].join('\n') + '\n';
  const res = attributeFile(ctx, 'src/a.js', { content, blameLines: blameAll(5, T0 + HOUR) });
  assert.deepEqual(kinds(res).slice(1, 4), ['agent', 'agent', 'agent']);
  assert.ok(res.slice(1, 4).every((r) => r.match === 'moved'));
  assert.equal(res[0].kind, 'human');
});

const WRAPPED = ['const widgetIds = flushCart(', "  'pending-route',", '  invoiceList.score,', ');'];
const ONE_LINE = "const widgetIds = flushCart('pending-route', invoiceList.score);";
const blameWith = (authorTime, committerTime, origPath) => ({ ...blameAt(committerTime), authorTime, committerTime, origPath });

test('a call the formatter wrapped is still the agent\'s, with a reflowed match', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', [ONE_LINE])]);
  const content = [...WRAPPED.slice(0, 3), ');'].join('\n') + '\n';
  const res = attributeFile(ctx, 'src/a.js', { content, blameLines: blameAll(4, T0 + HOUR) });
  assert.deepEqual(kinds(res), ['agent', 'agent', 'agent', 'trivial']);
  for (const r of res.slice(0, 3)) {
    assert.equal(r.match, 'reflowed');
    assert.equal(r.confidence, 'medium');
    assert.equal(r.event.prompt, 'make it work');
  }
  assert.equal(res[0].original, ONE_LINE);
});

test('a call the agent wrote wrapped, which a formatter joined, is the agent\'s', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', WRAPPED)]);
  const [r] = attributeFile(ctx, 'src/a.js', { content: ONE_LINE + '\n', blameLines: blameAll(1, T0 + HOUR) });
  assert.equal(r.kind, 'agent');
  assert.equal(r.match, 'reflowed');
  assert.equal(r.original, WRAPPED.join('\n'));
});

test('a wrapped human call next to a wrapped agent call stays human', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', [ONE_LINE])]);
  const human = ['const report = buildReport(', "  'monthly-report',", '  sessionTotal,', ');'];
  const content = [...WRAPPED.slice(0, 3), ');', ...human].join('\n') + '\n';
  const res = attributeFile(ctx, 'src/a.js', { content, blameLines: blameAll(8, T0 + HOUR) });
  assert.deepEqual(kinds(res).slice(0, 3), ['agent', 'agent', 'agent']);
  assert.deepEqual(kinds(res).slice(4, 7), ['human', 'human', 'human']);
  assert.ok(res.slice(4, 7).every((r) => r.match === undefined));
});

test('a joined line with a changed argument is not reflowed', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', WRAPPED)]);
  const changed = "const widgetIds = flushCart('pending-route', invoiceList.total);";
  const [r] = attributeFile(ctx, 'src/a.js', { content: changed + '\n', blameLines: blameAll(1, T0 + HOUR) });
  assert.notEqual(r.match, 'reflowed');
  assert.notEqual(r.kind, 'agent');
});

test('a file renamed with git mv keeps the credit for lines that came from its old path', () => {
  const block = ['const alpha = computeAlpha(input);', 'const beta = computeBeta(alpha);', 'return alpha + beta;'];
  const ctx = buildContext('/repo', [ev('/repo/src/old.js', block)]);
  const content = [...block, 'export default alpha;'].join('\n') + '\n';
  const origins = ['src/old.js', 'src/old.js', 'src/old.js', 'src/new.js'];
  const blame = origins.map((o) => blameWith(T0 + HOUR, T0 + HOUR, o));
  const res = attributeFile(ctx, 'src/new.js', { content, blameLines: blame });
  assert.deepEqual(kinds(res).slice(0, 3), ['agent', 'agent', 'agent']);
  assert.ok(res.slice(0, 3).every((r) => r.match === 'exact'), JSON.stringify(res.slice(0, 3).map((r) => r.match)));
  assert.equal(res[0].event.rel, 'src/old.js');
});

test('a two-line move is credited through the file it came from, as blame reports it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentblame-origin-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'a.js'), 'kept\n');
    const block = ['const alpha = computeAlpha(input);', 'const beta = computeBeta(alpha);', 'return alpha + beta;', 'return beta;', 'return alpha;'];
    const ctx = buildContext(dir, [ev(join(dir, 'src', 'a.js'), block)]);
    const content = ['import x from "y";', block[0], block[1], 'export default run(x);'].join('\n') + '\n';
    const origins = ['src/b.js', 'src/a.js', 'src/a.js', 'src/b.js'];
    const blame = origins.map((o) => blameWith(T0 + HOUR, T0 + HOUR, o));
    const res = attributeFile(ctx, 'src/b.js', { content, blameLines: blame });
    assert.deepEqual(kinds(res).slice(1, 3), ['agent', 'agent']);
    assert.ok(res.slice(1, 3).every((r) => r.event.rel === 'src/a.js'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a moved block whose author date predates the agent edit is not credited (rebased look-alike)', () => {
  const block = ['const alpha = computeAlpha(input);', 'const beta = computeBeta(alpha);', 'return alpha + beta;'];
  const ctx = buildContext('/repo', [ev('/repo/src/b.js', block)]);
  const content = ['import x from "y";', ...block, 'export default alpha;'].join('\n') + '\n';
  // Written by a person before the agent edit, then replayed by a rebase two hours after it.
  const rebased = Array.from({ length: 5 }, () => blameWith(T0 - 2 * HOUR, T0 + 2 * HOUR, 'src/a.js'));
  assert.deepEqual(kinds(attributeFile(ctx, 'src/a.js', { content, blameLines: rebased })).slice(1, 4), ['human', 'human', 'human']);
  const authored = Array.from({ length: 5 }, () => blameWith(T0 + HOUR, T0 + 2 * HOUR, 'src/a.js'));
  assert.deepEqual(kinds(attributeFile(ctx, 'src/a.js', { content, blameLines: authored })).slice(1, 4), ['agent', 'agent', 'agent']);
});

test('a fuzzy match whose author date predates the agent edit is not credited', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', ['const total = computeTotal(items);'])]);
  const content = 'const total = computeTotal(items, tax);\n';
  const rebased = [blameWith(T0 - 2 * HOUR, T0 + 2 * HOUR, 'src/a.js')];
  assert.equal(attributeFile(ctx, 'src/a.js', { content, blameLines: rebased })[0].kind, 'human');
  const authored = [blameWith(T0 + HOUR, T0 + 2 * HOUR, 'src/a.js')];
  assert.equal(attributeFile(ctx, 'src/a.js', { content, blameLines: authored })[0].kind, 'modified');
});

test('an amended commit keeps the credit of its exact same-file line', () => {
  const ctx = buildContext('/repo', [ev('/repo/src/a.js', ['export const x = compute(1);'])]);
  // `git commit --amend`: the author date stays at the agent's time, the committer date moves on.
  const amended = [blameWith(T0 - 2 * HOUR, T0 + 2 * HOUR, 'src/a.js')];
  const [r] = attributeFile(ctx, 'src/a.js', { content: 'export const x = compute(1);\n', blameLines: amended });
  assert.equal(r.kind, 'agent');
  assert.equal(r.match, 'exact');
});

test('summarize computes the agent share over attributable lines', () => {
  const s = summarize([{ kind: 'agent' }, { kind: 'modified' }, { kind: 'human' }, { kind: 'trivial' }, { kind: 'unknown' }]);
  assert.equal(s.attributable, 3);
  assert.ok(Math.abs(s.agentShare - 2 / 3) < 1e-9);
});

// The index behind fuzzyMatch must pick exactly what a plain scan with similarity() picks.
function scanFuzzy(ctx, paths, line, b, valid) {
  if (normalizeLine(line).length < 12) return null;
  let best = null;
  for (const path of paths) {
    for (const entry of ctx.byPath.get(path) || []) {
      if (!valid(entry, b) || entry.text == null) continue;
      const s = similarity(line, entry.text);
      if (s >= 0.72 && (!best || s > best.sim || (s === best.sim && entry.ev.ts > best.entry.ev.ts))) best = { sim: s, entry };
    }
  }
  return best;
}

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('fuzzyMatch agrees with a plain similarity() scan on random pools, queries and timestamps', () => {
  const rnd = seeded(20261228);
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const words = ['const', 'let', 'return', 'compute', 'total', 'items', 'tax', 'user', 'name', 'value', 'result',
    'fetchAll', '(', ')', '{', '}', '=', '+', ';', '"text"', "'quoted'", '[i]', '=>', '.map', 'null', '0'];
  const line = (n) => Array.from({ length: n }, () => pick(words)).join(' ');
  const mutate = (s) => {
    const i = Math.floor(rnd() * s.length);
    switch (Math.floor(rnd() * 5)) {
      case 0: return s.slice(0, i) + pick(words) + s.slice(i);      // inserted token
      case 1: return s.slice(0, i) + s.slice(i + 1);                 // deleted character
      case 2: return s.slice(0, i) + pick(['x', '1', '"', ' ']) + s.slice(i + 1); // changed character
      case 3: return s + ' ' + pick(words);                          // appended token
      default: return '    ' + s.toUpperCase();                      // reindented, different case
    }
  };
  const paths = ['src/a.js', 'src/b.js', 'src/c.js'];
  let matches = 0;
  let ties = 0;
  for (let round = 0; round < 300; round++) {
    const events = [];
    const pool = [];
    for (let k = 0; k < 4 + Math.floor(rnd() * 6); k++) {
      const rel = pick(paths);
      const texts = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => {
        const base = rnd() < 0.3 && pool.length ? pick(pool) : line(1 + Math.floor(rnd() * 12));
        pool.push(base);
        return rnd() < 0.4 ? mutate(base) : base;
      });
      // Few distinct timestamps, so equal-similarity ties on ts are common.
      events.push({ source: 'claude', sessionId: 's', ts: T0 + Math.floor(rnd() * 4) * 1000, file: '/repo/' + rel, rel, tool: 'Edit', verified: true,
        added: texts.map((text, i) => ({ text, block: 0, pos: i })) });
    }
    const ctx = buildContext('/repo', events);
    for (let q = 0; q < 25; q++) {
      const query = rnd() < 0.6 ? mutate(pick(pool)) : line(1 + Math.floor(rnd() * 10));
      const scanned = paths.filter(() => rnd() < 0.8).sort(() => rnd() - 0.5);
      if (rnd() < 0.2) scanned.push('src/missing.js');
      const cutoff = T0 + Math.floor(rnd() * 5) * 1000;
      const valid = rnd() < 0.3 ? () => true : (entry) => entry.ev.ts <= cutoff;
      const got = fuzzyMatch(ctx, scanned, query, null, valid);
      const want = scanFuzzy(ctx, scanned, query, null, valid);
      assert.equal(got?.entry ?? null, want?.entry ?? null, `entry for ${JSON.stringify(query)}`);
      assert.equal(got?.sim ?? null, want?.sim ?? null, `similarity for ${JSON.stringify(query)}`);
      if (want) matches++;
      if (want && scanned.some((p) => (ctx.byPath.get(p) || []).some((e) => e !== want.entry && e.text != null && valid(e, null) && similarity(query, e.text) === want.sim && e.ev.ts === want.entry.ev.ts))) ties++;
    }
  }
  // The random data must actually exercise matches and ties, or the agreement proves little.
  assert.ok(matches > 500, `only ${matches} matches`);
  assert.ok(ties > 20, `only ${ties} ties`);
});
