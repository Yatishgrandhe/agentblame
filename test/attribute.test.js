import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attributeFile, buildContext, relPathFor, summarize } from '../src/attribute.js';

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

test('summarize computes the agent share over attributable lines', () => {
  const s = summarize([{ kind: 'agent' }, { kind: 'modified' }, { kind: 'human' }, { kind: 'trivial' }, { kind: 'unknown' }]);
  assert.equal(s.attributable, 3);
  assert.ok(Math.abs(s.agentShare - 2 / 3) < 1e-9);
});
