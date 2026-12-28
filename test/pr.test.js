import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildContext, loadContext } from '../src/attribute.js';
import { noteForCommit } from '../src/commands/notes.js';
import { addedLines, failUnderCheck, parseRange, prReport, renderMarkdown, renderTerminal } from '../src/commands/pr.js';

const BIN = fileURLToPath(new URL('../bin/agentblame.js', import.meta.url));
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const at = (iso) => Date.parse(iso);
const unix = (iso) => `@${Math.floor(at(iso) / 1000)} +0000`;

function git(cwd, args, env = {}) {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd, encoding: 'utf8',
    env: {
      ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.test',
      GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.test', ...env,
    },
  });
}

// Lines the agent PR adds to src/a.js. They match the transcript-style events below.
const AGENT_A = [
  'export function makeWidget(name) {',
  '  const widget = new Widget(name);',
  '  widget.enable(true);',
  '  return widget;',
  'export const DEFAULT_TIMEOUT = 5000;',
  'export const MAX_RETRIES = 3;',
];
const HUMAN_A = [
  "export const hand = writtenByHand('x');",
  "export const other = writtenByHandToo('y');", // gets an event 3 hours after the commit: must stay human
];
const HUMAN_OLD = [
  'export const legacyOne = computeLegacy(alpha);',
  'export const legacyTwo = computeLegacy(beta);',
];
const AGENT_B = ['export function helperFromAgent(value) {'];
const HUMAN_B = ['export const bHuman = handWritten();'];

const LONG_PROMPT = `add a widget factory with defaults, key sk-ant-abcdefghijklmnopqrstuvwx for /Users/alice/proj ${'lorem '.repeat(40)}`;

const EVENTS = [
  { source: 'claude', sessionId: 's-widget', ts: at('2026-01-12T09:00:00Z'), model: 'claude-opus-5-5',
    prompt: LONG_PROMPT, rel: 'src/a.js', file: 'src/a.js', tool: 'Edit', verified: true,
    added: AGENT_A.map((text, pos) => ({ text, block: 0, pos })) },
  { source: 'claude', sessionId: 's-helper', ts: at('2026-01-12T09:00:00Z'), model: 'claude-opus-5-5',
    prompt: 'add a helper', rel: 'src/b.js', file: 'src/b.js', tool: 'Write', verified: true,
    added: AGENT_B.map((text, pos) => ({ text, block: 0, pos })) },
  { source: 'claude', sessionId: 's-late', ts: at('2026-01-12T13:00:00Z'), model: 'claude-opus-5-5',
    prompt: 'late edit that must not match', rel: 'src/a.js', file: 'src/a.js', tool: 'Edit', verified: true,
    added: [{ text: HUMAN_A[1], block: 0, pos: 0 }] },
];

/**
 * Base commit, a hand-written commit 2 days earlier, then the agent PR commit.
 * Expected classification of the PR range (base..head):
 *   src/a.js: 6 agent, 2 human, 2 unknown, 1 trivial ("}")
 *   src/b.js: 1 agent, 1 human
 */
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'agentblame-pr-'));
  dirs.push(dir);
  git(dir, ['init', '-q']);
  mkdirSync(join(dir, 'src'));
  const commit = (msg, when) => {
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', msg], { GIT_AUTHOR_DATE: unix(when), GIT_COMMITTER_DATE: unix(when) });
    return git(dir, ['rev-parse', 'HEAD']).trim();
  };
  writeFileSync(join(dir, 'src/a.js'), 'export function existing() {\n  return 1;\n}\n');
  const base = commit('base', '2026-01-10T09:00:00Z');
  appendFileSync(join(dir, 'src/a.js'), HUMAN_OLD.join('\n') + '\n');
  commit('hand edit', '2026-01-10T11:00:00Z');
  appendFileSync(join(dir, 'src/a.js'), [...AGENT_A, '}', ...HUMAN_A].join('\n') + '\n');
  writeFileSync(join(dir, 'src/b.js'), [...AGENT_B, ...HUMAN_B].join('\n') + '\n');
  const head = commit('agent PR', '2026-01-12T10:00:00Z');
  return { dir, base, head };
}

const ctxFor = (dir) => buildContext(dir, EVENTS);

test('parseRange accepts base, base..head, base...head and defaults head to HEAD', () => {
  assert.deepEqual(parseRange('main'), { base: 'main', head: 'HEAD' });
  assert.deepEqual(parseRange('main..feat'), { base: 'main', head: 'feat' });
  assert.deepEqual(parseRange('main...feat'), { base: 'main', head: 'feat' });
  assert.deepEqual(parseRange('main..'), { base: 'main', head: 'HEAD' });
});

test('addedLines returns only added lines with their line numbers in head', () => {
  const { dir, base, head } = makeRepo();
  const added = addedLines(dir, base, head);
  assert.deepEqual([...added.keys()].sort(), ['src/a.js', 'src/b.js']);
  assert.equal(added.get('src/a.js').length, 11); // 2 hand-written + 6 agent + "}" + 2 hand-written
  assert.equal(added.get('src/a.js')[0].line, 4);
  assert.equal(added.get('src/a.js')[0].text, HUMAN_OLD[0]);
});

test('counts and percentages for a PR, matched from in-memory events', () => {
  const { dir, base, head } = makeRepo();
  const r = prReport(ctxFor(dir), `${base}..${head}`);
  assert.deepEqual(r.lines, { added: 12, agent: 7, human: 3, unknown: 2, trivial: 1 });
  assert.equal(r.agentShare.toFixed(3), (7 / 12).toFixed(3));
  assert.equal(r.knownShare.toFixed(3), (10 / 12).toFixed(3));
  const a = r.files.find((f) => f.file === 'src/a.js');
  assert.deepEqual([a.added, a.agent, a.human, a.unknown, a.trivial], [10, 6, 2, 2, 1]);
  const b = r.files.find((f) => f.file === 'src/b.js');
  assert.deepEqual([b.added, b.agent, b.human, b.unknown], [2, 1, 1, 0]);
});

test('an event later than the commit (plus slack) does not attribute the line', () => {
  const { dir, base, head } = makeRepo();
  const r = prReport(ctxFor(dir), `${base}..${head}`);
  // The "late" event matches HUMAN_A[1] by text but postdates the commit: it is human.
  assert.equal(r.lines.human, 3);
  assert.equal(r.files.find((f) => f.file === 'src/a.js').agent, 6);
});

test('the same lines attributed through a git note written by noteForCommit', () => {
  const { dir, base, head } = makeRepo();
  const note = noteForCommit(ctxFor(dir), head, { prompts: true });
  assert.ok(note, 'noteForCommit should produce a note for the agent commit');
  git(dir, ['notes', '--ref=agentblame', 'add', '-f', '-m', JSON.stringify(note), head]);

  const ctx = loadContext(dir, { claude: false, codex: false, opencode: false, cache: false });
  const r = prReport(ctx, `${base}..${head}`);
  assert.deepEqual(r.lines, { added: 12, agent: 7, human: 3, unknown: 2, trivial: 1 });
  const p = r.prompts.find((x) => x.sessionId === 's-widget');
  assert.ok(p, 'prompt comes back from the note');
  assert.ok(p.prompt.includes('widget factory'), 'prompt text is in the note when --prompts is used');
});

test('notes leave prompt text out by default and keep sessions, models and line hashes', () => {
  const { dir, head } = makeRepo();
  const ctx = ctxFor(dir);
  const note = noteForCommit(ctx, head, {});
  assert.ok(note, 'agent commit gets a note');
  const text = JSON.stringify(note);
  assert.ok(!text.includes('"prompt"'), 'no prompt field in the default note');
  assert.ok(!text.includes('widget factory'));
  assert.ok(!text.includes('lorem'));
  for (const e of note.entries) {
    assert.ok(e.sessionId, 'session id kept');
    assert.ok(e.model, 'model kept');
    assert.ok(e.ts > 0, 'timestamp kept');
    assert.ok(e.lines.length > 0 && e.lines.every((h) => /^[0-9a-f]+$/.test(h)), 'line hashes kept');
  }
  const withPrompts = noteForCommit(ctx, head, { prompts: true });
  assert.ok(JSON.stringify(withPrompts).includes('widget factory'), 'prompts only with the opt-in');
});

test('@mentions in prompt text are neutralized in the markdown report', () => {
  const report = {
    range: { base: 'a', head: 'b' },
    lines: { added: 1, agent: 1, human: 0, unknown: 0, trivial: 0 },
    agentShare: 1,
    files: [{ file: 'x.js', added: 1, agent: 1, human: 0, unknown: 0, agentShare: 1 }],
    prompts: [{ sessionId: 's', source: 'claude', model: 'm', lines: 1, prompt: 'ping @octocat and @team/dev' }],
  };
  const md = renderMarkdown(report);
  assert.ok(!md.includes('@octocat'), 'no live mention of octocat');
  assert.ok(!md.includes('@team'), 'no live mention of team');
  assert.ok(md.includes('@​octocat'));
  assert.ok(md.includes('@​team/dev'));
});

test('markdown has the table, the summary, the footer and no HTML marker', () => {
  const { dir, base, head } = makeRepo();
  const md = renderMarkdown(prReport(ctxFor(dir), `${base}..${head}`));
  assert.match(md, /^## agentblame report/);
  assert.ok(md.includes('| file | added | agent | human-or-unknown | % agent |'));
  assert.ok(md.includes('| src/a.js | 10 | 6 | 4 | 60.0% |'));
  assert.ok(md.includes('| src/b.js | 2 | 1 | 1 | 50.0% |'));
  assert.ok(md.includes('| **Total** | 12 | 7 | 5 | 58.3% |'));
  assert.ok(md.includes('58.3% of 12 added lines were written by agents'));
  assert.ok(md.includes('### Top prompts'));
  assert.ok(md.includes('unknown'), 'footer explains unknown');
  assert.ok(!md.includes('<!-- agentblame -->'), 'the marker is added by the action, not the CLI');
});

test('markdown truncates prompts to 120 characters and redacts secrets and paths', () => {
  const { dir, base, head } = makeRepo();
  const md = renderMarkdown(prReport(ctxFor(dir), `${base}..${head}`));
  assert.ok(!md.includes('sk-ant-abcdefgh'), 'API key is redacted');
  assert.ok(!md.includes('/Users/alice'), 'home path is redacted');
  assert.ok(md.includes('…'), 'long prompt is cut with an ellipsis');
  assert.ok(!/(lorem ){10}/.test(md), 'prompt body is truncated');
});

test('--no-prompts leaves no prompt text in markdown, JSON or the terminal view', () => {
  const { dir, base, head } = makeRepo();
  const r = prReport(ctxFor(dir), `${base}..${head}`, { noPrompts: true });
  const md = renderMarkdown(r, { noPrompts: true });
  const term = renderTerminal(r, { noPrompts: true });
  const json = JSON.stringify(r);
  for (const out of [md, term, json]) {
    assert.ok(!out.includes('widget factory'));
    assert.ok(!out.includes('lorem'));
    assert.ok(!out.includes('late edit'));
  }
  assert.ok(!md.includes('### Top prompts'));
  assert.ok(!json.includes('"prompt"'));
});

test('--fail-under-attributed compares known provenance with the threshold', () => {
  const { dir, base, head } = makeRepo();
  const r = prReport(ctxFor(dir), `${base}..${head}`);
  assert.equal(failUnderCheck(r, 80).ok, true); // 83.3% known
  assert.equal(failUnderCheck(r, 83).ok, true);
  assert.equal(failUnderCheck(r, 90).ok, false);
  assert.equal(failUnderCheck(r, 100).ok, false);
});

test('an empty range has nothing to check and passes the gate', () => {
  const { dir, head } = makeRepo();
  const ctx = ctxFor(dir);
  const r = prReport(ctx, `${head}..${head}`);
  assert.equal(r.lines.added, 0);
  assert.equal(failUnderCheck(r, 100).ok, true);
  assert.match(renderMarkdown(r), /No attributable lines/);
});

test('the CLI writes JSON, markdown without prompts, and exits 1 under the threshold', () => {
  const { dir, base, head } = makeRepo();
  const note = noteForCommit(ctxFor(dir), head, {});
  git(dir, ['notes', '--ref=agentblame', 'add', '-f', '-m', JSON.stringify(note), head]);
  const run = (args) => spawnSync(process.execPath, [BIN, ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', AGENTBLAME_CLAUDE_DIR: '/nonexistent', AGENTBLAME_CODEX_DIR: '/nonexistent', OPENCODE_DB: '/nonexistent', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  const range = `${base}..${head}`;

  const json = run(['pr', range, '--json', '--no-claude', '--no-codex']);
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.deepEqual(parsed.lines, { added: 12, agent: 7, human: 3, unknown: 2, trivial: 1 });

  const pass = run(['pr', range, '--fail-under-attributed', '80', '--no-claude', '--no-codex']);
  assert.equal(pass.status, 0, pass.stderr);

  const fail = run(['pr', range, '--fail-under-attributed', '90', '--no-claude', '--no-codex']);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /below the required 90%/);

  const md = run(['pr', range, '--markdown', '--no-prompts', '--no-claude', '--no-codex']);
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /^## agentblame report/);
  assert.ok(!md.stdout.includes('widget factory'));
  assert.ok(!md.stdout.includes('<!-- agentblame -->'));
});
