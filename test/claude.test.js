import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeProjectDir, loadClaudeEvents, parseClaudeTranscript, projectDirsFor } from '../src/sources/claude.js';

const line = (o) => JSON.stringify(o);
const TS = '2026-01-10T10:00:00.000Z';
const user = (content, extra = {}) => ({ type: 'user', timestamp: TS, sessionId: 's1', cwd: '/repo', message: { role: 'user', content }, ...extra });
const toolUse = (id, name, input) => ({
  type: 'assistant', timestamp: TS, sessionId: 's1', cwd: '/repo',
  message: { role: 'assistant', model: 'claude-opus-4-1-20250805', content: [{ type: 'tool_use', id, name, input }] },
});
const toolResult = (id, extra = {}, isError = false) => ({
  type: 'user', timestamp: TS, sessionId: 's1',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done', is_error: isError }] },
  ...extra,
});
const transcript = (objs) => objs.map(line).join('\n');

test('Edit with a structuredPatch yields only the added lines, verified, under the right prompt', () => {
  const text = transcript([
    user('add a greeting'),
    toolUse('t1', 'Edit', { file_path: '/repo/src/hello.js', old_string: 'a', new_string: 'b' }),
    toolResult('t1', {
      toolUseResult: {
        filePath: '/repo/src/hello.js',
        structuredPatch: [{
          oldStart: 1, oldLines: 2, newStart: 1, newLines: 3,
          lines: [' const x = 1;', '-const y = 2;', '+const y = 3;', '+export const greet = () => "hi";', ' console.log(x);'],
        }],
      },
    }),
  ]);
  const evs = parseClaudeTranscript(text, '/home/u/.claude/projects/p/s.jsonl');
  assert.equal(evs.length, 1);
  const [ev] = evs;
  assert.equal(ev.file, '/repo/src/hello.js');
  assert.equal(ev.verified, true);
  assert.equal(ev.prompt, 'add a greeting');
  assert.equal(ev.tool, 'Edit');
  assert.equal(ev.model, 'claude-opus-4-1-20250805');
  assert.deepEqual(ev.added.map((a) => a.text), ['const y = 3;', 'export const greet = () => "hi";']);
});

test('Write with toolUseResult.type create yields every line', () => {
  const text = transcript([
    user('create the file'),
    toolUse('w1', 'Write', { file_path: '/repo/src/new.js', content: 'a\nb\nc\n' }),
    toolResult('w1', { toolUseResult: { type: 'create', filePath: '/repo/src/new.js', content: 'a\nb\nc\n' } }),
  ]);
  const [ev] = parseClaudeTranscript(text);
  assert.deepEqual(ev.added.map((a) => a.text), ['a', 'b', 'c']);
  assert.equal(ev.verified, true);
});

test('a tool_result with is_error produces no event', () => {
  const text = transcript([
    user('try an edit'),
    toolUse('e1', 'Edit', { file_path: '/repo/a.js', old_string: 'x', new_string: 'y' }),
    toolResult('e1', { toolUseResult: 'Error: old_string not found' }, true),
  ]);
  assert.deepEqual(parseClaudeTranscript(text), []);
});

test('an Edit whose result has originalFile but no structuredPatch falls back to input, dropping lines that already existed', () => {
  const text = transcript([
    user('tweak it'),
    toolUse('e2', 'Edit', { file_path: '/repo/a.js', old_string: 'old', new_string: 'keep\nnew line' }),
    toolResult('e2', { toolUseResult: { filePath: '/repo/a.js', originalFile: 'keep\nold line\n' } }),
  ]);
  const [ev] = parseClaudeTranscript(text);
  assert.deepEqual(ev.added.map((a) => a.text), ['new line']);
  assert.equal(ev.verified, false);
});

test('isMeta user messages do not replace the prompt', () => {
  const text = transcript([
    user('the real prompt'),
    user('Caveat: this is injected context', { isMeta: true }),
    toolUse('m1', 'Write', { file_path: '/repo/m.js', content: 'export const m = 1;\n' }),
    toolResult('m1', { toolUseResult: { type: 'create', filePath: '/repo/m.js', content: 'export const m = 1;\n' } }),
  ]);
  const [ev] = parseClaudeTranscript(text);
  assert.equal(ev.prompt, 'the real prompt');
});

test('a Bash edit with bashEditDiff yields one event per file', () => {
  const text = transcript([
    user('rename things with sed'),
    toolUse('b1', 'Bash', { command: 'sed -i s/x/y/ a.js b.js' }),
    toolResult('b1', {
      toolUseResult: {
        bashEditDiff: {
          files: [
            { filePath: '/repo/a.js', hunks: [{ newStart: 3, lines: [' x', '+alpha', '-beta'] }] },
            { filePath: '/repo/b.js', hunks: [{ newStart: 1, lines: ['+gamma'] }] },
          ],
        },
      },
    }),
  ]);
  const evs = parseClaudeTranscript(text);
  assert.equal(evs.length, 2);
  assert.deepEqual(evs.map((e) => e.file), ['/repo/a.js', '/repo/b.js']);
  assert.deepEqual(evs[0].added.map((a) => a.text), ['alpha']);
  assert.deepEqual(evs[1].added.map((a) => a.text), ['gamma']);
  assert.ok(evs.every((e) => e.verified && e.prompt === 'rename things with sed'));
});

test('a Bash call without bashEditDiff yields nothing', () => {
  const text = transcript([
    user('list files'),
    toolUse('b2', 'Bash', { command: 'ls' }),
    toolResult('b2', { toolUseResult: { stdout: 'a.js' } }),
  ]);
  assert.deepEqual(parseClaudeTranscript(text), []);
});

test('api-request-blob telemetry lines are ignored, even when they look like prompts', () => {
  const text = transcript([
    user('real prompt'),
    { type: 'api-request-blob', timestamp: TS, message: { role: 'user', content: 'should never be a prompt' } },
    toolUse('t9', 'Write', { file_path: '/repo/z.js', content: 'export const z = 9;\n' }),
    toolResult('t9', { toolUseResult: { type: 'create', filePath: '/repo/z.js', content: 'export const z = 9;\n' } }),
  ]);
  const [ev] = parseClaudeTranscript(text);
  assert.equal(ev.prompt, 'real prompt');
});

test('the prefilter keeps a needed tool_result even when the line is very large', () => {
  const big = 'x'.repeat(300000);
  const text = transcript([
    user('big output edit'),
    toolUse('big1', 'Write', { file_path: '/repo/big.js', content: 'const ok = 1;\n' }),
    toolResult('big1', { toolUseResult: { type: 'create', filePath: '/repo/big.js', content: 'const ok = 1;\n' }, big }),
  ]);
  const evs = parseClaudeTranscript(text);
  assert.equal(evs.length, 1);
  assert.deepEqual(evs[0].added.map((a) => a.text), ['const ok = 1;']);
});

test('the prefilter does not drop tool results for calls that were never pending', () => {
  const text = transcript([
    user('read a file'),
    toolUse('r1', 'Read', { file_path: '/repo/a.js' }),
    toolResult('r1', { toolUseResult: { type: 'text', filePath: '/repo/a.js', structuredPatch: [{ newStart: 1, lines: ['+nope'] }] } }),
  ]);
  assert.deepEqual(parseClaudeTranscript(text), []);
});

test('subagent transcripts are flagged as subagent', () => {
  const text = transcript([
    user('delegate'),
    toolUse('s9', 'Write', { file_path: '/repo/sub.js', content: 'export const s = 1;\n' }),
    toolResult('s9', { toolUseResult: { type: 'create', filePath: '/repo/sub.js', content: 'export const s = 1;\n' } }),
  ]);
  const [ev] = parseClaudeTranscript(text, '/x/projects/p/abc/subagents/agent-1.jsonl');
  assert.equal(ev.subagent, true);
});

test('command prompts keep their arguments', () => {
  const text = transcript([
    user('<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>main</command-args>'),
    toolUse('c1', 'Write', { file_path: '/repo/c.js', content: 'export const c = 3;\n' }),
    toolResult('c1', { toolUseResult: { type: 'create', filePath: '/repo/c.js', content: 'export const c = 3;\n' } }),
  ]);
  const [ev] = parseClaudeTranscript(text);
  assert.equal(ev.prompt, '/review main');
});

test('encodeProjectDir replaces every non-alphanumeric character', () => {
  assert.equal(encodeProjectDir('/Users/me/my.repo'), '-Users-me-my-repo');
});

test('projectDirsFor selects exact, parent and child project dirs, but not look-alikes or unrelated dirs', () => {
  const base = mkdtempSync(join(tmpdir(), 'ab-proj-'));
  try {
    const names = [
      '-Users-me-opensource-agentblame', // exact
      '-Users-me', // session started in a parent dir
      '-Users-me-opensource-agentblame-claude-worktrees-feat', // worktree under the repo
      '-Users-me-opensource-agentblame2', // look-alike sibling: not a match
      '-Users-me-other-project', // unrelated
    ];
    for (const n of names) mkdirSync(join(base, n));
    const got = projectDirsFor(base, '/Users/me/opensource/agentblame').map((p) => p.slice(base.length + 1)).sort();
    assert.deepEqual(got, [
      '-Users-me',
      '-Users-me-opensource-agentblame',
      '-Users-me-opensource-agentblame-claude-worktrees-feat',
    ].sort());
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('projectDirsFor also matches the path without a /private prefix', () => {
  const base = mkdtempSync(join(tmpdir(), 'ab-priv-'));
  try {
    mkdirSync(join(base, '-Users-me-repo'));
    mkdirSync(join(base, '-private-Users-me-repo'));
    const got = projectDirsFor(base, '/private/Users/me/repo').map((p) => p.slice(base.length + 1)).sort();
    assert.deepEqual(got, ['-Users-me-repo', '-private-Users-me-repo']);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

const bashHeredoc = (id, command) => toolUse(id, 'Bash', { command });

test('a Bash heredoc file creation yields an unverified Bash event with the body lines', () => {
  const text = transcript([
    user('make the component'),
    bashHeredoc('h1', "cd /repo && cat > src/components/Card.tsx <<'EOF'\nexport function Card() {\n  return null;\n}\nEOF"),
    toolResult('h1', {}), // plain success, no toolUseResult
  ]);
  const evs = parseClaudeTranscript(text);
  assert.equal(evs.length, 1);
  const [ev] = evs;
  assert.equal(ev.file, '/repo/src/components/Card.tsx');
  assert.equal(ev.tool, 'Bash');
  assert.equal(ev.verified, false);
  assert.equal(ev.prompt, 'make the component');
  assert.deepEqual(ev.added.map((a) => [a.text, a.block, a.pos]), [
    ['export function Card() {', 0, 0], ['  return null;', 0, 1], ['}', 0, 2],
  ]);
});

test('a heredoc with a relative path resolves against the transcript cwd', () => {
  const text = transcript([
    user('relative write'),
    bashHeredoc('h2', "cat > src/rel.js <<EOF\nexport const r = 1;\nEOF"),
    toolResult('h2', {}),
  ]);
  const [ev] = parseClaudeTranscript(text);
  assert.equal(ev.file, '/repo/src/rel.js');
});

test('a heredoc whose Bash call failed produces no event', () => {
  const text = transcript([
    user('try the write'),
    bashHeredoc('h3', "cat > /repo/nope.js <<'EOF'\nx\nEOF"),
    toolResult('h3', { toolUseResult: 'Error' }, true),
  ]);
  assert.deepEqual(parseClaudeTranscript(text), []);
});

test('bashEditDiff covers one file and a heredoc creates another: both get events, no duplicate', () => {
  const text = transcript([
    user('sed one file and create another'),
    bashHeredoc('h4', "sed -i s/a/b/ /repo/old.js && cat > /repo/new.js <<'EOF'\nfresh one\nfresh two\nEOF"),
    toolResult('h4', {
      toolUseResult: {
        bashEditDiff: { files: [{ filePath: '/repo/old.js', hunks: [{ newStart: 1, lines: ['+changed'] }] }] },
      },
    }),
  ]);
  const evs = parseClaudeTranscript(text);
  assert.deepEqual(evs.map((e) => e.file), ['/repo/old.js', '/repo/new.js']);
  assert.equal(evs[0].verified, true);
  assert.equal(evs[1].verified, false);
  assert.deepEqual(evs[1].added.map((a) => a.text), ['fresh one', 'fresh two']);
});

test('a heredoc fed to a non-file command (python3 - <<EOF) yields nothing', () => {
  const text = transcript([
    user('run a script'),
    bashHeredoc('h5', "python3 - <<'EOF'\nprint('hi')\nEOF"),
    toolResult('h5', {}),
  ]);
  assert.deepEqual(parseClaudeTranscript(text), []);
});

test('an unresolvable $VAR heredoc target yields nothing', () => {
  const text = transcript([
    user('write to a variable path'),
    bashHeredoc('h6', "cat > $OUT/file.js <<'EOF'\nx\nEOF"),
    toolResult('h6', {}),
  ]);
  assert.deepEqual(parseClaudeTranscript(text), []);
});

// ---------------------------------------------------------------------------
// Claude Code 2.1.3xx log shapes
// ---------------------------------------------------------------------------

const writeCall = (id, file, content) => [
  toolUse(id, 'Write', { file_path: file, content }),
  toolResult(id, { toolUseResult: { type: 'create', filePath: file, content } }),
];
const promptOf = (text) => {
  const [ev] = parseClaudeTranscript(transcript([...text, ...writeCall('pw', '/repo/p.js', 'export const p = 1;\n')]));
  return ev.prompt;
};
const queued = (attachment, extra = {}) => ({ type: 'attachment', timestamp: TS, sessionId: 's1', attachment: { type: 'queued_command', commandMode: 'prompt', ...attachment }, ...extra });

test('a compaction summary does not replace the prompt, whatever text it starts with', () => {
  const summary = 'This session is being continued from a previous conversation that ran out of context. The summary below covers it.';
  assert.equal(promptOf([user('fix the parser'), user(summary, { isCompactSummary: true, isVisibleInTranscriptOnly: true })]), 'fix the parser');
  assert.equal(promptOf([user('fix the parser'), user('<artifact-content-authored-by-others>old stuff</artifact-content-authored-by-others>\n' + summary, { isCompactSummary: true })]), 'fix the parser');
  assert.equal(promptOf([user('fix the parser'), user('only visible in the transcript', { isVisibleInTranscriptOnly: true })]), 'fix the parser');
  // the prompt after the summary is a real one again
  assert.equal(promptOf([user('fix the parser'), user(summary, { isCompactSummary: true }), user('now the lexer')]), 'now the lexer');
});

test('user lines the harness or another agent wrote are not prompts: origin task-notification, peer, coordinator', () => {
  for (const kind of ['task-notification', 'peer', 'coordinator', 'unclassified']) {
    assert.equal(promptOf([user('the person asked this'), user('something from elsewhere', { origin: { kind } })]), 'the person asked this', kind);
  }
  assert.equal(promptOf([user('first'), user('second', { origin: { kind: 'human' } })]), 'second');
  assert.equal(promptOf([user('first'), user('no origin recorded, an SDK or older client', {})]), 'no origin recorded, an SDK or older client');
});

test('a prompt that follows a system-reminder block in the same message keeps its text', () => {
  const sr = '<system-reminder>\nthe date is today\n</system-reminder>';
  assert.equal(promptOf([user([{ type: 'text', text: sr }, { type: 'text', text: 'rename the module' }], { origin: { kind: 'human' } })]), 'rename the module');
  assert.equal(promptOf([user(`${sr}\nrename the module`)]), 'rename the module');
  // a message of nothing but a reminder is no prompt
  assert.equal(promptOf([user('keep this one'), user(sr)]), 'keep this one');
});

test('shell commands the person ran with ! and their output are not prompts', () => {
  assert.equal(promptOf([user('real task'), user('<bash-input>ls</bash-input>', { origin: { kind: 'human' } }), user('<bash-stdout>a.js</bash-stdout><bash-stderr></bash-stderr>')]), 'real task');
});

test('a prompt typed while the agent was working (queued_command) becomes the current prompt', () => {
  const text = transcript([
    user('start the refactor'),
    ...writeCall('q1', '/repo/a.js', 'export const a = 1;\n'),
    queued({ prompt: 'also handle the empty case', origin: { kind: 'human' }, humanTurn: true }),
    ...writeCall('q2', '/repo/b.js', 'export const b = 2;\n'),
  ]);
  const evs = parseClaudeTranscript(text);
  assert.deepEqual(evs.map((e) => e.prompt), ['start the refactor', 'also handle the empty case']);
});

test('a queued prompt given as content blocks, and one recorded as typed locally without an origin, count', () => {
  const blocks = [{ type: 'text', text: 'blocks prompt' }, { type: 'image', source: {} }];
  assert.equal(promptOf([user('first'), queued({ prompt: blocks, origin: { kind: 'human' } })]), 'blocks prompt');
  assert.equal(promptOf([user('first'), queued({ prompt: 'typed locally', rowSource: 'local' })]), 'typed locally');
});

test('queued commands from task notifications, peers, reminders, or of unknown origin are not prompts', () => {
  const cases = [
    queued({ prompt: '<task-notification>done</task-notification>', origin: { kind: 'task-notification' }, commandMode: 'task-notification' }),
    queued({ prompt: 'hello from another agent', origin: { kind: 'peer' }, isMeta: true }),
    queued({ prompt: 'typed text', origin: { kind: 'human' }, textNotTyped: true }),
    queued({ prompt: 'a harness row', rowSource: 'harness' }),
    queued({ prompt: 'no origin and no row source' }),
    queued({ prompt: 'recorded', commandMode: 'task-notification', rowSource: 'local' }),
    queued({ prompt: '<system-reminder>x</system-reminder>', origin: { kind: 'human' } }),
  ];
  for (const c of cases) assert.equal(promptOf([user('keep me'), c]), 'keep me', JSON.stringify(c.attachment));
});

test('queued commands inside a subagent transcript are ignored', () => {
  const text = transcript([
    user('brief from the parent'),
    queued({ prompt: 'message for the agent', origin: { kind: 'human' } }),
    ...writeCall('sq', '/repo/s.js', 'export const s = 1;\n'),
  ]);
  const [ev] = parseClaudeTranscript(text, '/x/projects/p/abc/subagents/agent-1.jsonl');
  assert.equal(ev.prompt, 'brief from the parent');
});

const bashEdit = (id, command, bed, extra = {}) => [
  toolUse(id, 'Bash', { command }),
  toolResult(id, { toolUseResult: { bashEditDiff: bed, ...extra } }),
];
const hunkOf = (...adds) => ({ newStart: 1, oldStart: 1, lines: adds.map((a) => `+${a}`) });

test('bashEditDiff marked shared, unavailable or screened is not trusted: nothing is credited from it', () => {
  for (const flag of ['shared', 'unavailable', 'screened']) {
    const text = transcript([user('run it'), ...bashEdit('d1', 'npm run build', { files: [{ filePath: '/repo/a.js', hunks: [hunkOf('x')] }], [flag]: true })]);
    assert.deepEqual(parseClaudeTranscript(text), [], flag);
  }
  const ok = transcript([user('run it'), ...bashEdit('d2', 'sed -i s/a/b/ a.js', { files: [{ filePath: '/repo/a.js', hunks: [hunkOf('x')] }], shared: false, unavailable: false })]);
  assert.equal(parseClaudeTranscript(ok).length, 1);
});

test('a shared diff does not stop a heredoc the command certainly wrote from being read', () => {
  const text = transcript([
    user('write it'),
    ...bashEdit('d3', "cat > /repo/n.js <<'EOF'\nexport const n = 1;\nEOF", { files: [{ filePath: '/repo/n.js', hunks: [hunkOf('something else')] }, { filePath: '/repo/other.js', hunks: [hunkOf('theirs')] }], shared: true }),
  ]);
  const evs = parseClaudeTranscript(text);
  assert.deepEqual(evs.map((e) => [e.file, e.verified]), [['/repo/n.js', false]]);
  assert.deepEqual(evs[0].added.map((a) => a.text), ['export const n = 1;']);
});

test('files a git checkout, pull or merge changed hold other people\'s text: no credit from the diff', () => {
  for (const cmd of ['git checkout feature', 'git pull origin main', 'cd /repo && git merge topic && npm test', 'git stash pop']) {
    const text = transcript([user('switch branch'), ...bashEdit('g1', cmd, { files: [{ filePath: '/repo/a.js', hunks: [hunkOf('from a teammate')] }] })]);
    assert.deepEqual(parseClaudeTranscript(text), [], cmd);
  }
  const fine = transcript([user('commit'), ...bashEdit('g2', 'git add -A && git commit -m "git pull later" && sed -i s/a/b/ a.js', { files: [{ filePath: '/repo/a.js', hunks: [hunkOf('mine')] }] })]);
  assert.equal(parseClaudeTranscript(fine).length, 1);
});

test('bashEditDiff: created file without hunks, deleted file, and a file with no added line yield no event', () => {
  const text = transcript([user('x'), ...bashEdit('e1', 'touch a.js; rm b.js', {
    files: [
      { filePath: '/repo/a.js', created: true, hunks: [] },
      { filePath: '/repo/b.js', deleted: true, hunks: [{ newStart: 0, lines: ['-gone'] }] },
      { filePath: '/repo/c.js', hunks: [{ newStart: 1, lines: ['-only removed'] }] },
    ],
  })]);
  assert.deepEqual(parseClaudeTranscript(text), []);
});

test('bashEditDiff: a created file carries its whole content in its hunk', () => {
  const text = transcript([user('x'), ...bashEdit('e2', 'python3 gen.py', { files: [{ filePath: '/repo/gen.js', created: true, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: ['+one', '+two'] }] }] })]);
  const [ev] = parseClaudeTranscript(text);
  assert.deepEqual(ev.added.map((a) => [a.text, a.pos]), [['one', 1], ['two', 2]]);
  assert.equal(ev.verified, true);
});

test('bashEditDiff: a file whose hunks hold fewer added lines than changedLines says was cut short and is dropped', () => {
  const files = [
    { filePath: '/repo/a.js', hunks: [hunkOf('one', 'two')] },
    { filePath: '/repo/b.js', hunks: [hunkOf('three')] },
  ];
  const text = transcript([user('x'), ...bashEdit('t1', 'sed -i s/a/b/ a.js b.js', { files, moreFiles: 0, changedLines: [{ added: 2, removed: 0 }, { added: 9, removed: 0 }] })]);
  assert.deepEqual(parseClaudeTranscript(text).map((e) => e.file), ['/repo/a.js']);
  // With files left out (moreFiles > 0) changedLines is not in the order of files, so it proves nothing about either.
  const text2 = transcript([user('x'), ...bashEdit('t2', 'sed -i s/a/b/ a.js b.js', { files, moreFiles: 3, changedLines: [{ added: 40, removed: 0 }, { added: 7, removed: 0 }, null, null, null] })]);
  assert.deepEqual(parseClaudeTranscript(text2).map((e) => e.file), ['/repo/a.js', '/repo/b.js']);
});

test('a background Bash call reports success before it runs: only a write nothing could precede is read', () => {
  const text = transcript([
    user('start it'),
    toolUse('bg1', 'Bash', { command: "cat > /repo/first.js <<'EOF'\nexport const f = 1;\nEOF", run_in_background: true }),
    toolResult('bg1', { toolUseResult: { backgroundTaskId: 'b123' } }),
    toolUse('bg2', 'Bash', { command: "npm test && cat > /repo/late.js <<'EOF'\nexport const l = 1;\nEOF", run_in_background: true }),
    toolResult('bg2', { toolUseResult: { backgroundTaskId: 'b124' } }),
    toolUse('fg', 'Bash', { command: "npm test && cat > /repo/fg.js <<'EOF'\nexport const g = 1;\nEOF" }),
    toolResult('fg', {}),
  ]);
  assert.deepEqual(parseClaudeTranscript(text).map((e) => e.file), ['/repo/first.js', '/repo/fg.js']);
});

test('an interrupted Bash call yields no command-derived write', () => {
  const text = transcript([
    user('go'),
    toolUse('i1', 'Bash', { command: "cat > /repo/i.js <<'EOF'\nx = 1\nEOF" }),
    toolResult('i1', { toolUseResult: { interrupted: true } }),
  ]);
  assert.deepEqual(parseClaudeTranscript(text), []);
});

test('a heredoc to a variable path assigned earlier is read; unsure lines of an unquoted heredoc are left out but keep their position', () => {
  const text = transcript([
    user('write config'),
    toolUse('v1', 'Bash', { command: 'D=/repo/conf\ncat > $D/app.sh <<EOF\nset -e\necho $HOME\nrun_it\nEOF' }),
    toolResult('v1', {}),
  ]);
  const [ev] = parseClaudeTranscript(text);
  assert.equal(ev.file, '/repo/conf/app.sh');
  assert.deepEqual(ev.added.map((a) => [a.text, a.pos]), [['set -e', 0], ['run_it', 2]]);
});

test('a subagent event keeps the parent\'s brief as agentTask and is marked as carrying the agent\'s prompt', () => {
  const text = transcript([
    user('Please update the config file as described.'),
    ...writeCall('sa1', '/repo/c.js', 'export const c = 1;\n'),
  ]);
  const [ev] = parseClaudeTranscript(text, '/x/projects/p/abc/subagents/agent-77.jsonl');
  assert.equal(ev.prompt, 'Please update the config file as described.');
  assert.equal(ev.agentTask, 'Please update the config file as described.');
  assert.equal(ev.promptSource, 'agent');
  assert.equal(ev.agentId, '77');
});

// --- sessions on disk: linking subagents to the person's prompt, and copies by resumed sessions ---

const SID = '11111111-1111-4111-8111-111111111111';
function sandbox() {
  const base = mkdtempSync(join(tmpdir(), 'ab-sess-'));
  const projects = join(base, 'projects');
  const dir = join(projects, '-repo');
  mkdirSync(dir, { recursive: true });
  return { base, projects, dir, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}
const at = (iso, o) => ({ ...o, timestamp: iso });
const jl = (objs) => objs.map(line).join('\n') + '\n';
const T0 = '2026-02-01T10:00:00.000Z', T1 = '2026-02-01T10:05:00.000Z', T2 = '2026-02-01T10:10:00.000Z', T3 = '2026-02-01T10:15:00.000Z';
const sid = (s, o) => ({ ...o, sessionId: s });
const agentSpawn = (id, brief) => toolUse(id, 'Agent', { description: 'do it', prompt: brief });

function mainWithSpawns(dir, sessionId = SID) {
  writeFileSync(join(dir, `${sessionId}.jsonl`), jl([
    at(T0, sid(sessionId, user('person prompt one'))),
    at(T1, sid(sessionId, agentSpawn('spawn1', 'brief for agent one'))),
    at(T2, sid(sessionId, queuedAt('person prompt two'))),
    at(T2, sid(sessionId, agentSpawn('spawn2', 'brief for agent two'))),
  ]));
}
const queuedAt = (text) => ({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: text, origin: { kind: 'human' } } });
function agentFile(dir, sessionId, name, brief, { when = T3, file = '/repo/sub.js', toolId = `${name}-w`, meta, nestedUnder } = {}) {
  const sub = join(dir, sessionId, 'subagents', ...(nestedUnder ? ['workflows', nestedUnder] : []));
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, `agent-${name}.jsonl`), jl([
    at(when, sid(sessionId, user(brief, { isSidechain: true, agentId: name }))),
    at(when, sid(sessionId, toolUse(toolId, 'Write', { file_path: file, content: `export const ${name} = 1;\n` }))),
    // a subagent result carries no toolUseResult, only text
    at(when, sid(sessionId, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: `File created successfully at: ${file}` }] } })),
  ]));
  if (meta) writeFileSync(join(sub, `agent-${name}.meta.json`), JSON.stringify(meta));
}

test('a subagent edit is attributed to the person\'s prompt that started it (found through meta.toolUseId); the brief stays in agentTask', () => {
  const sb = sandbox();
  try {
    mainWithSpawns(sb.dir);
    agentFile(sb.dir, SID, 'a1', 'brief for agent one', { meta: { toolUseId: 'spawn1', agentType: 'general-purpose' } });
    agentFile(sb.dir, SID, 'a2', 'brief for agent two', { file: '/repo/sub2.js', meta: { toolUseId: 'spawn2' } });
    const evs = loadClaudeEvents(sb.projects, { root: '/repo', cache: false }).filter((e) => e.subagent);
    const byFile = Object.fromEntries(evs.map((e) => [e.file, e]));
    assert.equal(byFile['/repo/sub.js'].prompt, 'person prompt one');
    assert.equal(byFile['/repo/sub.js'].agentTask, 'brief for agent one');
    assert.equal(byFile['/repo/sub.js'].promptSource, 'person');
    assert.equal(byFile['/repo/sub2.js'].prompt, 'person prompt two');
    assert.equal(byFile['/repo/sub2.js'].promptTs, Date.parse(T2));
  } finally { sb.cleanup(); }
});

test('a subagent with no meta (or a workflow agent) is tied to the person\'s prompt in effect when it started', () => {
  const sb = sandbox();
  try {
    mainWithSpawns(sb.dir);
    agentFile(sb.dir, SID, 'early', 'brief', { when: '2026-02-01T10:01:00.000Z', file: '/repo/early.js' });
    agentFile(sb.dir, SID, 'wf', 'brief', { when: T3, file: '/repo/wf.js', nestedUnder: 'wf_abc', meta: { workflowPhase: 'build' } });
    const evs = loadClaudeEvents(sb.projects, { root: '/repo', cache: false });
    const byFile = Object.fromEntries(evs.map((e) => [e.file, e]));
    assert.equal(byFile['/repo/early.js'].prompt, 'person prompt one');
    assert.equal(byFile['/repo/wf.js'].prompt, 'person prompt two');
  } finally { sb.cleanup(); }
});

test('a nested subagent is followed up through its parent agent to the person\'s prompt', () => {
  const sb = sandbox();
  try {
    mainWithSpawns(sb.dir);
    // agent a1 (spawned by the main session) itself spawns inner
    const sub = join(sb.dir, SID, 'subagents');
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, 'agent-a1.jsonl'), jl([
      at(T3, sid(SID, user('brief for agent one', { isSidechain: true, agentId: 'a1' }))),
      at(T3, sid(SID, agentSpawn('inner1', 'brief for inner'))),
    ]));
    writeFileSync(join(sub, 'agent-a1.meta.json'), JSON.stringify({ toolUseId: 'spawn1' }));
    agentFile(sb.dir, SID, 'inner', 'brief for inner', { file: '/repo/inner.js', meta: { toolUseId: 'inner1', parentAgentId: 'a1' } });
    const [ev] = loadClaudeEvents(sb.projects, { root: '/repo', cache: false });
    assert.equal(ev.file, '/repo/inner.js');
    assert.equal(ev.prompt, 'person prompt one');
    assert.equal(ev.agentTask, 'brief for inner');
  } finally { sb.cleanup(); }
});

test('a subagent whose parent cannot be found keeps the agent\'s brief and says so', () => {
  const sb = sandbox();
  try {
    agentFile(sb.dir, SID, 'lost', 'only the brief is known', { meta: { toolUseId: 'nope' } });
    const [ev] = loadClaudeEvents(sb.projects, { root: '/repo', cache: false });
    assert.equal(ev.prompt, 'only the brief is known');
    assert.equal(ev.promptSource, 'agent');
  } finally { sb.cleanup(); }
});

test('subagent prompts are resolved after the cache: a cached run gives the same answer, and the parent changing is noticed', () => {
  const sb = sandbox();
  const xdg = join(sb.base, 'xdg');
  const prev = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = xdg;
  try {
    mainWithSpawns(sb.dir);
    agentFile(sb.dir, SID, 'a1', 'brief for agent one', { meta: { toolUseId: 'spawn1' } });
    const first = loadClaudeEvents(sb.projects, { root: '/repo' });
    const second = loadClaudeEvents(sb.projects, { root: '/repo' });
    assert.deepEqual(second, first);
    assert.equal(second[0].prompt, 'person prompt one');
    // the sub file's own cache entry holds the brief only
    const entries = readdirSync(join(xdg, 'agentblame', 'v3')).map((f) => readFileSync(join(xdg, 'agentblame', 'v3', f), 'utf8'));
    assert.ok(entries.some((t) => t.includes('"promptSource":"agent"') && !t.includes('person prompt one')));
    // rewrite the parent's first prompt: the subagent's event follows without touching its own file
    const mainFile = join(sb.dir, `${SID}.jsonl`);
    writeFileSync(mainFile, readFileSync(mainFile, 'utf8').replace('person prompt one', 'edited prompt'));
    const third = loadClaudeEvents(sb.projects, { root: '/repo' });
    assert.equal(third[0].prompt, 'edited prompt');
  } finally {
    if (prev === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prev;
    sb.cleanup();
  }
});

const SID2 = '22222222-2222-4222-8222-222222222222';
const SID3 = '33333333-3333-4333-8333-333333333333';
function sessionWithWrite(dir, sessionId, { fileSession = sessionId, derived, toolId = 'tw1' } = {}) {
  const lines = [];
  if (derived) lines.push({ type: 'derived-from', sessionId: derived.own ?? sessionId, sessions: derived.ancestors.map((id) => ({ id, via: 'resume', type: 'claude_code_session' })), v: 1 });
  lines.push(at(T0, sid(fileSession, user('the task'))));
  lines.push(at(T1, sid(fileSession, toolUse(toolId, 'Write', { file_path: '/repo/w.js', content: 'export const w = 1;\n' }))));
  lines.push(at(T1, sid(fileSession, toolResult(toolId, { toolUseResult: { type: 'create', filePath: '/repo/w.js', content: 'export const w = 1;\n' } }))));
  writeFileSync(join(dir, `${sessionId}.jsonl`), jl(lines));
}

test('a resumed session that repeats the lines of the earlier one (its lines still name the earlier session) counts the edit once, under the original', () => {
  const sb = sandbox();
  try {
    sessionWithWrite(sb.dir, SID);
    sessionWithWrite(sb.dir, SID2, { fileSession: SID, derived: { ancestors: [SID2] } });
    const evs = loadClaudeEvents(sb.projects, { root: '/repo', cache: false });
    assert.equal(evs.length, 1);
    assert.equal(evs[0].sessionId, SID);
    assert.ok(evs[0].transcript.endsWith(`${SID}.jsonl`));
  } finally { sb.cleanup(); }
});

test('a forked session whose copied lines carry its own id is a copy when its derived-from lists the source, also through a chain', () => {
  const sb = sandbox();
  try {
    sessionWithWrite(sb.dir, SID);
    sessionWithWrite(sb.dir, SID2, { derived: { ancestors: [SID] } });
    sessionWithWrite(sb.dir, SID3, { derived: { ancestors: [SID2] } });
    const evs = loadClaudeEvents(sb.projects, { root: '/repo', cache: false });
    assert.deepEqual(evs.map((e) => e.sessionId), [SID]);
  } finally { sb.cleanup(); }
});

test('a resumed session that names only itself is still the later copy of a file without such a record', () => {
  const sb = sandbox();
  try {
    sessionWithWrite(sb.dir, SID);
    sessionWithWrite(sb.dir, SID2, { derived: { ancestors: [SID2] } });
    assert.deepEqual(loadClaudeEvents(sb.projects, { root: '/repo', cache: false }).map((e) => e.sessionId), [SID]);
  } finally { sb.cleanup(); }
});

test('two unrelated sessions are never merged, even if a tool_use id repeats', () => {
  const sb = sandbox();
  try {
    sessionWithWrite(sb.dir, SID);
    sessionWithWrite(sb.dir, SID2);
    assert.equal(loadClaudeEvents(sb.projects, { root: '/repo', cache: false }).length, 2);
  } finally { sb.cleanup(); }
});

test('a subagent directory copied into a resumed session is not counted twice', () => {
  const sb = sandbox();
  try {
    sessionWithWrite(sb.dir, SID);
    sessionWithWrite(sb.dir, SID2, { fileSession: SID, derived: { ancestors: [SID2] } });
    agentFile(sb.dir, SID, 'a1', 'brief', { meta: { toolUseId: 'x' }, toolId: 'same-tool' });
    // the copy under the resumed session's directory: identical lines, still naming SID
    const copyDir = join(sb.dir, SID2, 'subagents');
    mkdirSync(copyDir, { recursive: true });
    writeFileSync(join(copyDir, 'agent-a1.jsonl'), readFileSync(join(sb.dir, SID, 'subagents', 'agent-a1.jsonl')));
    const evs = loadClaudeEvents(sb.projects, { root: '/repo', cache: false }).filter((e) => e.subagent);
    assert.equal(evs.length, 1);
    assert.ok(evs[0].transcript.includes(`${SID}/subagents`));
  } finally { sb.cleanup(); }
});

test('projectDirsFor takes several roots, so a repo\'s worktrees elsewhere are searched too', () => {
  const base = mkdtempSync(join(tmpdir(), 'ab-roots-'));
  try {
    for (const n of ['-Users-me-repo', '-Users-me--t3-worktrees-repo-feat', '-Users-me-unrelated']) mkdirSync(join(base, n));
    const got = projectDirsFor(base, ['/Users/me/repo', '/Users/me/.t3/worktrees/repo/feat']).map((p) => p.slice(base.length + 1)).sort();
    assert.deepEqual(got, ['-Users-me--t3-worktrees-repo-feat', '-Users-me-repo']);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
