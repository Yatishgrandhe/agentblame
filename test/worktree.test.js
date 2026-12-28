import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildContext, loadContext, relPathFor } from '../src/attribute.js';
import { repoRoot, worktrees } from '../src/git.js';
import { encodeProjectDir } from '../src/sources/claude.js';

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });

test('relPathFor maps a file in another checkout of the repo to the same path under root', () => {
  const others = ['/work/wt-a', '/elsewhere/wt-b'];
  assert.equal(relPathFor('/repo/src/a.js', '/repo', others), 'src/a.js');
  assert.equal(relPathFor('/work/wt-a/src/a.js', '/repo', others), 'src/a.js');
  assert.equal(relPathFor('/elsewhere/wt-b/lib/b.js', '/repo', others), 'lib/b.js');
  assert.equal(relPathFor('/unrelated/src/a.js', '/repo', others), null);
  assert.equal(relPathFor('/work/wt-abc/src/a.js', '/repo', others), null, 'a look-alike sibling directory is not the worktree');
  assert.equal(relPathFor('/work/wt-a/src/a.js', '/repo'), null, 'without the worktree list nothing outside root maps');
});

test('relPathFor: the most specific checkout wins, and the older in-repo worktree naming still maps', () => {
  // main checkout /repo, a linked worktree nested in it, and we run in /repo
  assert.equal(relPathFor('/repo/.claude/worktrees/x/src/a.js', '/repo', ['/repo/.claude/worktrees/x']), 'src/a.js');
  assert.equal(relPathFor('/repo/.claude/worktrees/gone/src/a.js', '/repo', []), 'src/a.js'); // removed worktree: the name says what it was
  assert.equal(relPathFor('/repo/.worktrees/y/src/a.js', '/repo'), 'src/a.js');
  // run inside the linked worktree: the main checkout and a sibling worktree both map
  const root = '/repo/.claude/worktrees/a';
  const others = ['/repo', '/repo/.claude/worktrees/b'];
  assert.equal(relPathFor('/repo/src/m.js', root, others), 'src/m.js');
  assert.equal(relPathFor('/repo/.claude/worktrees/b/src/n.js', root, others), 'src/n.js');
  assert.equal(relPathFor('/repo/.claude/worktrees/a/src/o.js', root, others), 'src/o.js');
});

test('relPathFor ignores the macOS /private prefix on either side', () => {
  assert.equal(relPathFor('/private/var/x/wt/a.js', '/var/x/repo', ['/var/x/wt']), 'a.js');
  assert.equal(relPathFor('/var/x/wt/a.js', '/private/var/x/repo', ['/private/var/x/wt']), 'a.js');
});

test('buildContext maps events from other checkouts when given them, and drops them otherwise', () => {
  const ev = { source: 'claude', sessionId: 's', ts: 1000, file: '/elsewhere/wt/src/a.js', added: [{ text: 'const a = 1;', block: 0, pos: 0 }] };
  assert.equal(buildContext('/repo', [ev], { worktrees: ['/elsewhere/wt'] }).events[0].rel, 'src/a.js');
  assert.equal(buildContext('/repo', [ev]).events.length, 0);
});

function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'ab-wt-')));
  const repo = join(base, 'repo');
  const outside = join(base, 'elsewhere', 'feature-wt');
  const claudeDir = join(base, 'projects');
  mkdirSync(repo, { recursive: true });
  mkdirSync(claudeDir);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), 'hello\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  mkdirSync(join(base, 'elsewhere'));
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', outside);
  return { base, repo, outside, claudeDir, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

const TS = '2030-01-01T00:00:00.000Z';
/** One session transcript, in the project dir named after `startedIn`, that writes `file`. */
function session(claudeDir, startedIn, sid, file, content) {
  const dir = join(claudeDir, encodeProjectDir(startedIn));
  mkdirSync(dir, { recursive: true });
  const id = `t-${sid}`;
  const L = [
    { type: 'user', timestamp: TS, sessionId: sid, cwd: startedIn, message: { role: 'user', content: `prompt of ${sid}` } },
    { type: 'assistant', timestamp: TS, sessionId: sid, cwd: startedIn, message: { role: 'assistant', model: 'm', content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: file, content } }] } },
    { type: 'user', timestamp: TS, sessionId: sid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, toolUseResult: { type: 'create', filePath: file, content } },
  ];
  writeFileSync(join(dir, `${sid}.jsonl`), L.map((o) => JSON.stringify(o)).join('\n') + '\n');
}

const opts = (fx, extra = {}) => ({ claudeDir: fx.claudeDir, codex: false, opencode: false, notes: false, cache: false, ...extra });

test('git.worktrees lists the main checkout first and linked worktrees wherever they are', () => {
  const fx = fixture();
  try {
    const list = worktrees(fx.repo);
    assert.deepEqual(list.map((w) => w.path), [fx.repo, fx.outside]);
    assert.equal(list[1].branch, 'refs/heads/feature');
    assert.deepEqual(worktrees(fx.outside).map((w) => w.path), [fx.repo, fx.outside], 'the same answer from inside a linked worktree');
    assert.deepEqual(worktrees(fx.base), [], 'not a repository');
  } finally { fx.cleanup(); }
});

test('running in the main checkout: edits in a worktree outside the repo, in sessions started there or in the main checkout, are read', () => {
  const fx = fixture();
  try {
    session(fx.claudeDir, fx.outside, 'started-in-wt', join(fx.outside, 'src', 'a.js'), 'export const a = 1;\n');
    session(fx.claudeDir, fx.repo, 'started-in-main', join(fx.outside, 'src', 'b.js'), 'export const b = 2;\n');
    session(fx.claudeDir, fx.repo, 'plain-main', join(fx.repo, 'src', 'c.js'), 'export const c = 3;\n');
    const ctx = loadContext(repoRoot(fx.repo), opts(fx));
    assert.deepEqual(ctx.events.map((e) => e.rel).sort(), ['src/a.js', 'src/b.js', 'src/c.js']);
    const a = ctx.events.find((e) => e.rel === 'src/a.js');
    assert.equal(a.prompt, 'prompt of started-in-wt');
  } finally { fx.cleanup(); }
});

test('running inside a linked worktree finds the sessions of the main checkout and of siblings', () => {
  const fx = fixture();
  try {
    session(fx.claudeDir, fx.repo, 'main-session', join(fx.repo, 'src', 'm.js'), 'export const m = 1;\n');
    session(fx.claudeDir, fx.outside, 'wt-session', join(fx.outside, 'src', 'w.js'), 'export const w = 1;\n');
    const ctx = loadContext(repoRoot(fx.outside), opts(fx));
    assert.deepEqual(ctx.events.map((e) => e.rel).sort(), ['src/m.js', 'src/w.js']);
  } finally { fx.cleanup(); }
});

test('an unrelated repository is never mapped, even when its sessions are loaded', () => {
  const fx = fixture();
  try {
    const other = join(fx.base, 'other-repo');
    mkdirSync(other);
    git(other, 'init', '-q', '-b', 'main');
    session(fx.claudeDir, other, 'other-session', join(other, 'src', 'a.js'), 'export const o = 1;\n');
    session(fx.claudeDir, fx.repo, 'mine', join(fx.repo, 'src', 'a.js'), 'export const mine = 1;\n');
    const ctx = loadContext(repoRoot(fx.repo), opts(fx, { deep: true }));
    assert.deepEqual(ctx.events.map((e) => e.prompt), ['prompt of mine']);
  } finally { fx.cleanup(); }
});

test('a worktree git still lists but whose directory is gone is mapped; once pruned it is not', () => {
  const fx = fixture();
  try {
    session(fx.claudeDir, fx.outside, 'gone-session', join(fx.outside, 'src', 'g.js'), 'export const g = 1;\n');
    rmSync(fx.outside, { recursive: true, force: true });
    assert.equal(worktrees(fx.repo).find((w) => w.path === fx.outside)?.prunable, true);
    assert.deepEqual(loadContext(repoRoot(fx.repo), opts(fx)).events.map((e) => e.rel), ['src/g.js']);
    git(fx.repo, 'worktree', 'prune');
    assert.deepEqual(loadContext(repoRoot(fx.repo), opts(fx)).events, []);
  } finally { fx.cleanup(); }
});

test('opts.worktrees overrides the discovery', () => {
  const fx = fixture();
  try {
    session(fx.claudeDir, fx.outside, 's', join(fx.outside, 'src', 'a.js'), 'export const a = 1;\n');
    assert.deepEqual(loadContext(repoRoot(fx.repo), opts(fx, { worktrees: [] })).events, [], 'no worktrees given: nothing outside root is read');
  } finally { fx.cleanup(); }
});

test('a Codex-managed worktree (<CODEX_HOME>/worktrees/<id>/<repo>) maps like any linked worktree while git lists it', () => {
  const fx = fixture();
  try {
    const codexWt = join(fx.base, 'codex-home', 'worktrees', 'ab12', 'repo');
    mkdirSync(join(fx.base, 'codex-home', 'worktrees', 'ab12'), { recursive: true });
    git(fx.repo, 'worktree', 'add', '-q', '-b', 'codex-x', codexWt);
    session(fx.claudeDir, fx.repo, 'in-codex-wt', join(codexWt, 'src', 'x.js'), 'export const x = 1;\n');
    assert.deepEqual(loadContext(repoRoot(fx.repo), opts(fx)).events.map((e) => e.rel), ['src/x.js']);
    // once git no longer lists it, nothing is guessed
    rmSync(codexWt, { recursive: true, force: true });
    git(fx.repo, 'worktree', 'prune');
    assert.deepEqual(loadContext(repoRoot(fx.repo), opts(fx)).events, []);
  } finally { fx.cleanup(); }
});

test('the default Codex sessions dir follows CODEX_HOME', () => {
  const fx = fixture();
  const prev = { c: process.env.CODEX_HOME, d: process.env.AGENTBLAME_CODEX_DIR };
  try {
    delete process.env.AGENTBLAME_CODEX_DIR;
    process.env.CODEX_HOME = join(fx.base, 'ch');
    const sessions = join(fx.base, 'ch', 'sessions', '2030', '01', '01');
    mkdirSync(sessions, { recursive: true });
    const lines = [
      { timestamp: TS, type: 'session_meta', payload: { id: 'cx1', cwd: fx.repo } },
    ];
    writeFileSync(join(sessions, 'rollout-cx1.jsonl'), lines.map((o) => JSON.stringify(o)).join('\n') + '\n');
    // The directory is read without error; an empty rollout yields no events.
    const ctx = loadContext(repoRoot(fx.repo), { claudeDir: fx.claudeDir, opencode: false, notes: false, cache: false });
    assert.deepEqual(ctx.events, []);
  } finally {
    for (const [k, v] of [['CODEX_HOME', prev.c], ['AGENTBLAME_CODEX_DIR', prev.d]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fx.cleanup();
  }
});
