import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeProjectDir, parseClaudeTranscript, projectDirsFor } from '../src/sources/claude.js';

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
