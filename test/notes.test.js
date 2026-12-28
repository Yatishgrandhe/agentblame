import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildContext } from '../src/attribute.js';
import { cmdNotes, commitInfoBatch, noteForCommit, noteFromInfo, parseAdditions } from '../src/commands/notes.js';
import { readNotes } from '../src/git.js';

const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// cmdNotes calls the git CLI through src/git.js, which reads identity from the environment.
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.test',
  GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.test',
});

function git(cwd, args, input) {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', input, maxBuffer: 1 << 30 });
}

// ---- A history with every case the reader has to get right -----------------------------
// Times are seconds after T0. Commit times are what the notes compare with transcript times.
const T0 = Date.parse('2026-01-10T09:00:00Z');
const cpath = (p) => `"${p.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\t/g, '\\t')}"`;

const SPEC = [
  // root commit: space, quote, tab, é, "++ " content, CRLF, a file to rename, a file to delete
  { id: 'root', s: 0, set: {
    'src/a b.js': 'export const spaced = 1;\n',
    'docs/my notes é.md': '# notes é\nagent note line\n',
    'src/say "hi".js': 'export const say = "hi";\n',
    'src/x\ty.js': 'export const tabbed = 2;\n',
    'src/plus.js': '++ literal plus\nplain line here\n',
    'src/crlf.js': 'const crlf = 1;\r\nconst crlf2 = 2;\r\n',
    'src/old.js': 'export const renamed = 3;\n',
    'src/gone.js': 'export const gone = 4;\n',
    'src/conflict.js': 'one\ntwo\nthree\n',
  } },
  { id: 'main2', s: 600, set: {
    'src/a b.js': 'export const spaced = 1;\nexport const agentLine = 5;\n',
    'src/main.js': 'export const onMain = 6;\n',
  } },
  { id: 'side', s: 1200, from: 'main2', branch: 'side', set: {
    'src/side.js': 'export const onSide = 7;\n',
    'src/conflict.js': 'one\nS-side\nthree\n',
  } },
  { id: 'main3', s: 1800, set: { 'src/conflict.js': 'one\nM-main\nthree\n' } },
  // a merge that resolves a conflict: combined diff with two prefix columns
  { id: 'merge', s: 2400, merge: 'side', set: { 'src/conflict.js': 'one\nRESOLVED\n++ literal\nthree\n' } },
  { id: 'empty', s: 3000 },
  { id: 'rename', s: 3600, ren: [['src/old.js', 'src/new.js']] },
  { id: 'delete', s: 4200, del: ['src/gone.js'] },
];
// 450 linear commits, so the history crosses the 400-commit batch boundary.
for (let i = 0; i < 450; i++) {
  const lines = Array.from({ length: i + 1 }, (_, k) => `export const row${k} = ${k};\n`).join('');
  SPEC.push({ id: `big${i}`, s: 4800 + i * 60, set: { 'src/big.js': lines } });
}

// Invented agent events. Even big rows have an agent write, odd ones are human.
const EVENTS = [];
function agent(rel, texts, s, prompt = `prompt at ${s}`) {
  EVENTS.push({
    source: 'claude', sessionId: `s${s}`, ts: T0 + s * 1000, model: 'claude-opus-5-5', prompt,
    rel, file: rel, tool: 'Edit', verified: true, added: texts.map((text, pos) => ({ text, block: 0, pos })),
  });
}
agent('src/a b.js', ['export const spaced = 1;'], -5);
agent('docs/my notes é.md', ['agent note line'], -5, 'prompt with é and a key sk-ant-abcdefghijklmnopqrstuvwx');
agent('src/say "hi".js', ['export const say = "hi";'], -5);
agent('src/x\ty.js', ['export const tabbed = 2;'], -5);
agent('src/plus.js', ['++ literal plus'], -5);
agent('src/crlf.js', ['const crlf = 1;\r'], -5);
agent('src/old.js', ['export const renamed = 3;'], -5);
agent('src/a b.js', ['export const agentLine = 5;'], 500);
agent('src/main.js', ['export const onMain = 6;'], 720); // 2 minutes after its commit: inside the 5-minute slack
agent('src/side.js', ['export const onSide = 7;'], 1100);
agent('src/conflict.js', ['RESOLVED'], 2300);
agent('src/conflict.js', ['++ literal'], 2300);
agent('src/new.js', ['export const renamed = 3;'], 3500);
agent('src/old.js', ['export const renamed = 3;'], 3500); // same text, other file: must not match the rename
for (let i = 0; i < 450; i += 2) {
  const s = 4800 + i * 60;
  if (i === 0) agent('src/big.js', ['export const row0 = 0;'], s - 90, 'older prompt');
  agent('src/big.js', [`export const row${i} = ${i};`], s - 30, `prompt ${i}`);
}

/** Import SPEC with fast-import (fixture speed only; the code under test never uses it). */
function importHistory(dir) {
  const marks = new Map();
  let out = '';
  SPEC.forEach((c, i) => {
    const mark = i + 1;
    marks.set(c.id, mark);
    const when = `${Math.floor(T0 / 1000) + c.s} +0000`;
    const ref = c.branch ? `refs/heads/${c.branch}` : 'refs/heads/main';
    out += `commit ${ref}\nmark :${mark}\nauthor Dev <dev@example.test> ${when}\ncommitter Dev <dev@example.test> ${when}\n`;
    out += `data ${Buffer.byteLength(c.id)}\n${c.id}\n`;
    if (c.from) out += `from :${marks.get(c.from)}\n`;
    if (c.merge) out += `merge :${marks.get(c.merge)}\n`;
    for (const [p, text] of Object.entries(c.set || {})) out += `M 100644 inline ${cpath(p)}\ndata ${Buffer.byteLength(text)}\n${text}\n`;
    for (const [from, to] of c.ren || []) out += `R ${cpath(from)} ${cpath(to)}\n`;
    for (const p of c.del || []) out += `D ${cpath(p)}\n`;
  });
  git(dir, ['fast-import', '--quiet'], out);
}

function makeHistoryRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'agentblame-notes-'));
  dirs.push(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'diff.noprefix', 'true']); // our flags must override this
  importHistory(dir);
  return dir;
}

const shasOf = (dir) => git(dir, ['rev-list', 'HEAD']).trim().split('\n');

/** Each fixture commit's subject is its spec id. */
function shaByMessage(dir) {
  const m = new Map();
  for (const line of git(dir, ['log', '--all', '--format=%H %s']).trim().split('\n')) {
    const [sha, ...subject] = line.split(' ');
    m.set(subject.join(' '), sha);
  }
  return m;
}

/** The old reader: one `git show` per commit, then the same parser. */
function referenceInfo(root, sha) {
  const [ct, at] = git(root, ['show', '-s', '--format=%ct%n%at', sha]).trim().split('\n').map((x) => Number(x) * 1000);
  const diff = git(root, ['-c', 'core.quotePath=false', 'show', '--format=', '--no-color', '--no-renames', '--no-ext-diff',
    '--no-textconv', '--unified=0', '--cc', '--src-prefix=a/', '--dst-prefix=b/', sha]);
  return { commitTime: Math.max(ct, at), additions: parseAdditions(diff) };
}

/** The old notes reader: one `cat-file -p` per note. */
function readOneByOne(root) {
  const m = new Map();
  for (const line of git(root, ['notes', '--ref=agentblame', 'list']).split('\n')) {
    const [noteSha, commit] = line.trim().split(/\s+/);
    if (!noteSha || !commit) continue;
    try { m.set(commit, JSON.parse(git(root, ['cat-file', '-p', noteSha]))); } catch {}
  }
  return m;
}

function quietly(fn) {
  const log = console.log;
  console.log = () => {};
  try { return fn(); } finally { console.log = log; }
}

test('parseAdditions: an added line starting with "++ " or "--- " stays content', () => {
  const diff = [
    'diff --git a/f b/f', 'index 1..2 100644', '--- a/f', '+++ b/f',
    '@@ -1,1 +1,2 @@', '--- old', '+++ new', '+after',
  ].join('\n') + '\n';
  assert.deepEqual([...parseAdditions(diff).get('f')], ['++ new', 'after']);
});

test('parseAdditions: quoted names, trailing tab, non-ASCII and /dev/null', () => {
  const diff = [
    'diff --git "a/x\\ty.txt" "b/x\\ty.txt"', 'new file mode 100644', '--- /dev/null', '+++ "b/x\\ty.txt"', '@@ -0,0 +1 @@', '+tab',
    'diff --git a/a b.js b/a b.js', '--- /dev/null', '+++ b/a b.js\t', '@@ -0,0 +1 @@', '+spaced',
    'diff --git "a/say \\"hi\\".js" "b/say \\"hi\\".js"', '--- /dev/null', '+++ "b/say \\"hi\\".js"', '@@ -0,0 +1 @@', '+q',
    'diff --git "a/d\\303\\251.txt" "b/d\\303\\251.txt"', '--- /dev/null', '+++ "b/d\\303\\251.txt"', '@@ -0,0 +1 @@', '+e',
    'diff --git a/g b/g', '--- a/g', '+++ /dev/null', '@@ -1 +0,0 @@', '-gone',
    'diff --git a/h b/h', '--- a/h', '+++ b/h', '@@ -0,0 +1 @@', '+no eol', '\\ No newline at end of file',
  ].join('\n') + '\n';
  const files = parseAdditions(diff);
  assert.deepEqual([...files.keys()], ['x\ty.txt', 'a b.js', 'say "hi".js', 'dé.txt', 'h']);
  assert.deepEqual(files.get('a b.js'), ['spaced']);
  assert.deepEqual(files.get('h'), ['no eol']);
});

test('parseAdditions: combined (merge) hunks keep only lines added on every side', () => {
  const diff = [
    'diff --cc f.txt', 'index 6bf5d49,a3559bc..d3c6aed', '--- a/f.txt', '+++ b/f.txt',
    '@@@ -2,1 -2,1 +2,2 @@@ on', '- M-main', ' -S-side', '++RESOLVED', '++++ literal',
  ].join('\n') + '\n';
  assert.deepEqual([...parseAdditions(diff).get('f.txt')], ['RESOLVED', '++ literal']);
});

test('the history: batch reads equal one git show per commit, for every commit', () => {
  const dir = makeHistoryRepo();
  const shas = shasOf(dir);
  assert.ok(shas.length > 450, `history has ${shas.length} commits`);
  const batch = new Map();
  for (let i = 0; i < shas.length; i += 400) {
    for (const [sha, info] of commitInfoBatch(dir, shas.slice(i, i + 400))) batch.set(sha, info);
  }
  assert.equal(batch.size, shas.length);
  for (const sha of shas) assert.deepEqual(batch.get(sha), referenceInfo(dir, sha), sha);
});

test('the history: notes from the batch equal notes from the per-commit reference, and cover the edge cases', () => {
  const dir = makeHistoryRepo();
  const ctx = buildContext(dir, EVENTS);
  const shas = shasOf(dir);
  const byName = shaByMessage(dir);
  const batch = commitInfoBatch(dir, shas);
  for (const sha of shas) {
    const want = noteFromInfo(ctx, referenceInfo(dir, sha), { prompts: true });
    assert.deepEqual(noteFromInfo(ctx, batch.get(sha), { prompts: true }), want, sha);
    if (shas.indexOf(sha) < 40) assert.deepEqual(noteForCommit(ctx, sha, { prompts: true }), want, sha);
  }
  const noteOf = (id) => noteForCommit(ctx, byName.get(id), { prompts: true });
  assert.equal(byName.size, SPEC.length);
  // Root: each odd file name matched by its exact path (a quote or tab in git's output broke this before)
  const rootFiles = noteOf('root').entries.map((e) => e.file).sort();
  assert.deepEqual(rootFiles, ['docs/my notes é.md', 'src/a b.js', 'src/crlf.js', 'src/old.js', 'src/plus.js', 'src/say "hi".js', 'src/x\ty.js']);
  // Merge: the two lines added on top of both parents, and no others
  const mergeEntries = noteOf('merge').entries;
  assert.equal(mergeEntries.reduce((n, e) => n + e.lines.length, 0), 2);
  assert.ok(mergeEntries.every((e) => e.file === 'src/conflict.js'));
  assert.equal(noteOf('empty'), null);
  assert.equal(noteOf('delete'), null);
  assert.equal(noteOf('rename').entries[0].file, 'src/new.js');
  // Latest matching event wins: "older prompt" is 90 s before the commit, "prompt 0" is 30 s before
  assert.equal(noteOf('big0').entries[0].prompt, 'prompt 0');
  // A commit 2 minutes after the transcript write is inside the slack, so it matches
  assert.equal(noteOf('main2').entries.find((e) => e.file === 'src/main.js').lines.length, 1);
});

test('notes: writing 450+ commits, a second run changes nothing, and readNotes equals one-by-one reading', () => {
  const dir = makeHistoryRepo();
  const ctx = buildContext(dir, EVENTS);
  quietly(() => cmdNotes(ctx, 'HEAD', { prompts: true }));
  const first = git(dir, ['notes', '--ref=agentblame', 'list']);
  const notes = readNotes(dir);
  assert.ok(notes.size >= 200, `notes for ${notes.size} commits`); // every even big row, plus the edge cases
  assert.ok(shasOf(dir).slice(400).some((sha) => notes.has(sha)), 'notes in the second batch too');

  quietly(() => cmdNotes(ctx, 'HEAD', { prompts: true }));
  assert.equal(git(dir, ['notes', '--ref=agentblame', 'list']), first, 'same notes list after a second run');
  assert.deepEqual([...readNotes(dir)], [...notes], 'same note content after a second run');

  // Each note the same as the per-commit payload
  for (const [sha, note] of notes) assert.deepEqual(note, noteForCommit(ctx, sha, { prompts: true }), sha);

  // Malformed JSON on one commit is skipped; the others are read, including multi-byte UTF-8 in prompts
  const empty = shaByMessage(dir).get('empty');
  git(dir, ['notes', '--ref=agentblame', 'add', '-f', '-m', 'not json', empty]);
  const withBad = readNotes(dir);
  assert.equal(withBad.has(empty), false);
  assert.equal(withBad.size, notes.size);
  assert.deepEqual([...withBad.keys()], [...notes.keys()]);
  assert.deepEqual(withBad, readOneByOne(dir));
  assert.match(JSON.stringify([...withBad.values()]), /prompt with é/);
});

test('readNotes: zero notes, and a repository with no notes ref', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentblame-notes-empty-'));
  dirs.push(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'one']);
  assert.equal(readNotes(dir).size, 0);
  assert.deepEqual(readOneByOne(dir), new Map());
});
