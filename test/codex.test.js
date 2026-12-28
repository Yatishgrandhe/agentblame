import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import { loadCodexEvents, parseCodexRollout, parsePatch } from '../src/sources/codex.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/codex/${name}`, import.meta.url), 'utf8');
const texts = (f) => f.added.map((a) => a.text);

const envelope = [
  '*** Begin Patch',
  '*** Add File: src/new.js',
  '+export const a = 1;',
  '+export const b = 2;',
  '*** Update File: src/old.js',
  '@@ function foo() {',
  '-  return 1;',
  '+  return 2;',
  '   }',
  '*** End Patch',
].join('\n');

test('parsePatch reads Add File sections as all-added lines', () => {
  const [added] = parsePatch(envelope);
  assert.equal(added.path, 'src/new.js');
  assert.deepEqual(added.added.map((a) => a.text), ['export const a = 1;', 'export const b = 2;']);
});

test('parsePatch reads Update File sections, counting hunks as blocks', () => {
  const files = parsePatch(envelope);
  assert.equal(files.length, 2);
  const [, updated] = files;
  assert.equal(updated.path, 'src/old.js');
  assert.deepEqual(updated.added.map((a) => a.text), ['  return 2;']);
  assert.equal(updated.added[0].block, 1);
});

test('parsePatch ignores Delete File sections', () => {
  const files = parsePatch(['*** Begin Patch', '*** Delete File: gone.js', '-old', '*** End Patch'].join('\n'));
  assert.deepEqual(files, []);
});

test('parsePatch follows *** Move to: later hunks belong to the new path', () => {
  const files = parsePatch([
    '*** Begin Patch',
    '*** Update File: src/util.js',
    '*** Move to: src/lib/util.js',
    '@@',
    '-old();',
    '+new();',
    '*** End Patch',
  ].join('\n'));
  assert.equal(files.length, 1);
  assert.equal(files[0].path, 'src/lib/util.js');
  assert.deepEqual(texts(files[0]), ['new();']);
});

test('add-file fixture: one apply_patch adds one file with its lines', () => {
  const events = parseCodexRollout(fixture('add-file.jsonl'), 'add-file.jsonl');
  assert.equal(events.length, 1);
  const [ev] = events;
  assert.equal(ev.source, 'codex');
  assert.equal(ev.file, '/Users/dev/demo/src/greet.js');
  assert.equal(ev.tool, 'apply_patch');
  assert.equal(ev.toolUseId, 'call_add_01');
  assert.equal(ev.verified, true, 'patch_apply_end carries the changes that landed');
  assert.equal(ev.userModified, false);
  assert.equal(ev.subagent, false);
  assert.deepEqual(texts(ev), [
    'export function greet(name) {',
    '  return `hello ${name}`;',
    '}',
  ]);
});

test('add-file fixture: prompt skips environment_context and AGENTS.md messages', () => {
  const [ev] = parseCodexRollout(fixture('add-file.jsonl'), 'add-file.jsonl');
  assert.equal(ev.prompt, 'Add a greet helper in src/greet.js');
  assert.equal(ev.promptTs, Date.parse('2026-05-01T10:00:05.000Z'));
});

test('add-file fixture: model, cwd and session come from turn_context and session_meta', () => {
  const [ev] = parseCodexRollout(fixture('add-file.jsonl'), 'add-file.jsonl');
  assert.equal(ev.model, 'gpt-5-codex');
  assert.equal(ev.sessionId, '0196f0a1-7c2e-7b3a-9d1e-2f4a5b6c7d8e');
  assert.equal(ev.ts, Date.parse('2026-05-01T10:00:08.000Z'));
});

test('update fixture: multi-hunk update and *** Move to produce events with the right lines', () => {
  const events = parseCodexRollout(fixture('update-and-failed.jsonl'), 'update-and-failed.jsonl');
  const greet = events.find((e) => e.file === '/Users/dev/demo/src/greet.js');
  const util = events.find((e) => e.file === '/Users/dev/demo/src/lib/util.js');
  assert.ok(greet, 'update to src/greet.js is recorded');
  assert.ok(util, 'move to src/lib/util.js is recorded under the new path');
  assert.equal(events.filter((e) => e.file.endsWith('/src/util.js')).length, 0, 'the old path is not recorded');
  assert.deepEqual(texts(greet), [
    '',
    'export function greetEs(name) {',
    '  return `hola ${name}`;',
    '}',
    'export { greetEs };',
  ]);
  assert.deepEqual(greet.added.map((a) => a.block), [1, 1, 1, 1, 2]);
  assert.deepEqual(texts(util), ['export const trim = (s) => s.trim().toLowerCase();']);
});

test('update fixture: a failed patch is dropped', () => {
  const events = parseCodexRollout(fixture('update-and-failed.jsonl'), 'update-and-failed.jsonl');
  assert.equal(events.filter((e) => e.toolUseId === 'call_upd_02').length, 0);
  assert.equal(events.some((e) => e.added.some((a) => a.text.includes('adios'))), false);
  assert.equal(events.length, 2);
});

test('update fixture: events use the prompt in effect when the patch was made', () => {
  const events = parseCodexRollout(fixture('update-and-failed.jsonl'), 'update-and-failed.jsonl');
  for (const e of events) {
    assert.equal(e.prompt, 'Add a Spanish greeting and move util.js into lib/');
    assert.equal(e.model, 'gpt-5-codex');
  }
});

test('shell-heredoc fixture: heredoc write is recorded from exec_command, unverified', () => {
  const events = parseCodexRollout(fixture('shell-heredoc.jsonl'), 'shell-heredoc.jsonl');
  assert.equal(events.length, 1);
  const [ev] = events;
  assert.equal(ev.file, '/Users/dev/demo/docs/usage.md');
  assert.equal(ev.tool, 'exec_command');
  assert.equal(ev.toolUseId, 'call_sh_01');
  assert.equal(ev.verified, false);
  assert.deepEqual(texts(ev), ['# Usage', '', 'Run `agentblame` inside a git repo.']);
  assert.equal(ev.prompt, 'Write the usage notes to docs/usage.md');
});

test('shell-heredoc fixture: a python heredoc with no named file yields nothing', () => {
  const events = parseCodexRollout(fixture('shell-heredoc.jsonl'), 'shell-heredoc.jsonl');
  assert.equal(events.filter((e) => e.toolUseId === 'call_sh_02').length, 0);
});

test('a shell heredoc with an explicit non-zero exit is dropped', () => {
  const line = (o) => JSON.stringify(o);
  const text = [
    line({ timestamp: '2026-05-01T13:00:00.000Z', type: 'session_meta', payload: { id: 's1', cwd: '/w' } }),
    line({ timestamp: '2026-05-01T13:00:01.000Z', type: 'turn_context', payload: { cwd: '/w', model: 'm' } }),
    line({ timestamp: '2026-05-01T13:00:02.000Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: JSON.stringify({ cmd: "cat > out.txt <<'EOF'\nhi\nEOF" }) } }),
    line({ timestamp: '2026-05-01T13:00:03.000Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'Process exited with code 1\n' } }),
  ].join('\n');
  assert.deepEqual(parseCodexRollout(text, 'x.jsonl'), []);
});

test('a patch with no result, or a result that is not success, is dropped', () => {
  const line = (o) => JSON.stringify(o);
  const patch = '*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch\n';
  const call = { timestamp: '2026-05-01T13:00:00.000Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'p1', input: patch } };
  const noResult = line(call);
  const failed = [line(call), line({ timestamp: '2026-05-01T13:00:01.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'p1', output: 'apply_patch verification failed: Failed to find expected lines' } })].join('\n');
  assert.deepEqual(parseCodexRollout(noResult, 'x.jsonl'), []);
  assert.deepEqual(parseCodexRollout(failed, 'x.jsonl'), []);
});

test('model and cwd change with each turn_context, and each call uses the one in effect', () => {
  const line = (o) => JSON.stringify(o);
  const patch = (name) => `*** Begin Patch\n*** Add File: ${name}\n+x\n*** End Patch\n`;
  const ok = (id) => [
    line({ timestamp: '2026-05-01T14:00:00.000Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: id, input: patch(`${id}.txt`) } }),
    line({ timestamp: '2026-05-01T14:00:00.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: id, output: 'Success. Updated the following files:\nA x\n' } }),
  ];
  const text = [
    line({ timestamp: '2026-05-01T14:00:00.000Z', type: 'session_meta', payload: { id: 's2', cwd: '/repo/a' } }),
    line({ timestamp: '2026-05-01T14:00:00.000Z', type: 'turn_context', payload: { cwd: '/repo/a', model: 'model-one' } }),
    ...ok('first'),
    line({ timestamp: '2026-05-01T14:01:00.000Z', type: 'turn_context', payload: { cwd: '/repo/b', model: 'model-two' } }),
    ...ok('second'),
  ].join('\n');
  const events = parseCodexRollout(text, 'x.jsonl');
  const first = events.find((e) => e.toolUseId === 'first');
  const second = events.find((e) => e.toolUseId === 'second');
  assert.equal(first.model, 'model-one');
  assert.equal(first.file, '/repo/a/first.txt');
  assert.equal(second.model, 'model-two');
  assert.equal(second.file, '/repo/b/second.txt');
});

test('a rollout with no patch and no heredoc yields no events', () => {
  const text = [
    '{"timestamp":"2026-05-01T15:00:00.000Z","type":"session_meta","payload":{"id":"s3","cwd":"/w"}}',
    '{"timestamp":"2026-05-01T15:00:01.000Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"hello"}]}}',
  ].join('\n');
  assert.deepEqual(parseCodexRollout(text, 'x.jsonl'), []);
});

// ---------------------------------------------------------------------------------------------
// Logs written by the real codex-cli 0.180.0 (see test/fixtures/codex/README.md).
// ---------------------------------------------------------------------------------------------

const real = (name) => parseCodexRollout(fixture(name), name);
const byId = (events, id) => events.filter((e) => e.toolUseId === id);

test('real 0.180.0 edits: patches that landed are read from the harness FileChange record, verified', () => {
  const events = real('real-edits-resume.jsonl');
  assert.deepEqual(events.map((e) => [e.toolUseId, e.file.replace('/work/demo/', ''), e.verified]), [
    ['call_add', 'src/greet.js', true],
    ['call_add2', 'src/second.js', true],
    ['call_move', 'src/lib/util.js', true],
    ['call_sh_ok', 'docs/usage.md', false],
    ['call_sh_apply', 'src/viashell.js', true],
    ['call_resume_add', 'src/resume.js', true],
  ]);
  assert.deepEqual(texts(byId(events, 'call_add')[0]), ['export function greet(name) {', '  return `hello ${name}`;', '}']);
  assert.equal(byId(events, 'call_add')[0].tool, 'apply_patch');
});

test('real 0.180.0 edits: a move is recorded under the new path, with the diff lines', () => {
  const [mv] = byId(real('real-edits-resume.jsonl'), 'call_move');
  assert.equal(mv.file, '/work/demo/src/lib/util.js');
  assert.deepEqual(texts(mv), ['export const trim = (s) => s.trim().toLowerCase();']);
  assert.equal(mv.added[0].pos, 1);
});

test('real 0.180.0 edits: failed, rejected, denied and non-zero-exit calls are dropped', () => {
  const ids = new Set(real('real-edits-resume.jsonl').map((e) => e.toolUseId));
  assert.equal(ids.has('call_upd'), false, 'apply_patch verification failed');
  assert.equal(ids.has('call_bad'), false, 'apply_patch verification failed');
  assert.equal(ids.has('call_del'), false, 'a delete adds no lines');
  assert.equal(ids.has('call_sh_exit'), false, 'heredoc written, then the command exited 3');
  assert.equal(ids.has('call_sh_denied'), false, 'sandbox denied the write');
  assert.equal(ids.has('call_sh_py'), false, 'a python heredoc names no file');
});

test('real 0.180.0 edits: a resume appends to the same file, and its events carry the new prompt', () => {
  const events = real('real-edits-resume.jsonl');
  const first = byId(events, 'call_add')[0];
  const resumed = byId(events, 'call_resume_add')[0];
  assert.equal(first.prompt, 'Create the greeter and notes');
  assert.equal(resumed.prompt, 'Now add the resume file');
  assert.equal(resumed.sessionId, first.sessionId);
  assert.ok(resumed.promptTs > first.promptTs);
  assert.equal(new Set(events.map((e) => e.toolUseId)).size, events.length, 'no event twice');
});

test('real 0.180.0 edits: a workdir that is relative to the session cwd is resolved', () => {
  const lines = fixture('real-edits-resume.jsonl').split('\n');
  const text = lines.filter((l) => !l.includes('"call_sh_ok"') || l.includes('"type":"function_call"') || l.includes('"function_call_output"') || l.includes('CommandExecution')).join('\n');
  const patched = text.replace(
    /"arguments":"\{\\"cmd\\":\\"mkdir -p docs && cat > docs\/usage.md/,
    '"arguments":"{\\"workdir\\":\\"docs\\",\\"cmd\\":\\"cat > usage-2.md',
  );
  const [ev] = byId(parseCodexRollout(patched, 'x'), 'call_sh_ok');
  assert.equal(ev.file, '/work/demo/docs/usage-2.md');
});

test('real 0.180.0 fork: the file holds only the new turn, which keeps its own prompt', () => {
  const events = real('real-fork.jsonl');
  assert.deepEqual(events.map((e) => e.toolUseId), ['call_fork_add']);
  assert.equal(events[0].prompt, 'Fork: add the fork file');
  assert.equal(events[0].verified, true);
  assert.notEqual(events[0].sessionId, real('real-edits-resume.jsonl')[0].sessionId);
});

test('real 0.180.0 subagent: the child rollout is flagged and its prompt is the delegated task', () => {
  const [child] = real('real-subagent-child.jsonl');
  assert.equal(child.subagent, true);
  assert.equal(child.file, '/work/demo/src/child.js');
  assert.equal(child.prompt, 'CHILD_TASK_MARKER: create src/child.js');
  const [parent] = real('real-subagent-parent.jsonl');
  assert.equal(parent.subagent, false);
  assert.notEqual(parent.sessionId, child.sessionId);
});

test('real 0.180.0 subagent: a <subagent_notification> user message is not a prompt', () => {
  const text = fixture('real-subagent-parent.jsonl');
  assert.ok(text.includes('<subagent_notification>'), 'the fixture has the notification');
  const line = (o) => JSON.stringify(o);
  const extra = [
    line({ timestamp: '2026-12-28T05:40:00.000Z', type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'late', name: 'apply_patch', input: '*** Begin Patch\n*** Add File: late.js\n+x\n*** End Patch' } }),
    line({ timestamp: '2026-12-28T05:40:01.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'late', output: 'Success. Updated the following files:\nA late.js\n' } }),
  ].join('\n');
  const [, late] = parseCodexRollout(`${text}\n${extra}`, 'x');
  assert.equal(late.toolUseId, 'late');
  assert.equal(late.prompt, 'PARENT_PROMPT_MARKER spawn a helper and wait');
  assert.equal(late.file, '/work/demo/late.js');
});

test('real 0.180.0 subagent interrupted by the parent finishing: "aborted by user" is dropped', () => {
  assert.deepEqual(real('real-subagent-aborted.jsonl'), []);
});

test('real 0.180.0 compaction: a compacted line neither adds events nor changes the prompt', () => {
  const text = fixture('real-compaction.jsonl');
  assert.ok(text.includes('"type":"compacted"'));
  const events = parseCodexRollout(text, 'x');
  assert.deepEqual(events.map((e) => e.toolUseId), ['call_c1', 'call_c3']);
  for (const e of events) assert.equal(e.prompt, 'COMPACT_PROMPT write c1 then c3');
});

test('real 0.180.0 compaction: a summary that appears as a user message is not a prompt', () => {
  const summary = JSON.stringify({ timestamp: '2026-12-28T05:41:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Another language model started to solve this problem and produced a summary of its thinking process.\nSUMMARY' }] } });
  const patch = JSON.stringify({ timestamp: '2026-12-28T05:41:01.000Z', type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'after', name: 'apply_patch', input: '*** Begin Patch\n*** Add File: a.js\n+x\n*** End Patch' } });
  const out = JSON.stringify({ timestamp: '2026-12-28T05:41:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'after', output: 'Success. Updated the following files:\nA a.js\n' } });
  const after = parseCodexRollout(`${fixture('real-compaction.jsonl')}\n${summary}\n${patch}\n${out}`, 'x').at(-1);
  assert.equal(after.toolUseId, 'after');
  assert.equal(after.prompt, 'COMPACT_PROMPT write c1 then c3');
});

test('real 0.180.0 slow command: the exit code arrives after the call returned, and it was 2', () => {
  const text = fixture('real-slow-exec.jsonl');
  assert.ok(text.includes('Process running with session ID'));
  assert.deepEqual(parseCodexRollout(text, 'x'), []);
});

test('a still-running command is judged by the write_stdin poll that sees it exit, without CommandExecution', () => {
  const noItem = fixture('real-slow-exec.jsonl').split('\n').filter((l) => !l.includes('CommandExecution')).join('\n');
  assert.deepEqual(parseCodexRollout(noItem, 'x'), [], 'the poll says "Process exited with code 2"');
  const ok = noItem.replace('Process exited with code 2', 'Process exited with code 0');
  assert.equal(parseCodexRollout(ok, 'x').length, 1, 'exit 0 keeps the write');
});

test('real 0.180.0: a shell_command call that answers "unsupported call" wrote nothing', () => {
  const text = fixture('real-unsupported-shell.jsonl');
  assert.ok(text.includes('unsupported call: shell_command'));
  assert.ok(text.includes('patch rejected: writing outside of the project'));
  assert.deepEqual(parseCodexRollout(text, 'x'), []);
});

test('real 0.180.0 AGENTS.md: the message holding AGENTS.md and the environment is not the prompt', () => {
  const [ev] = real('real-agents-md.jsonl');
  assert.equal(ev.prompt, 'Add an agents file');
  assert.equal(ev.file, '/work/agents-demo/src/agents.js');
});

test('real 0.180.0 worktree: the path is the one under the managed worktree, as written', () => {
  const [ev] = real('real-worktree.jsonl');
  assert.equal(ev.file, '/home/dev/.codex/worktrees/a1b2/repo/src/wtflag.js');
  assert.equal(ev.verified, true);
});

test('a rollout rewritten by `codex migrate-rollouts` has no turn_context, so no model, but still reads', () => {
  const text = fixture('real-migrated.jsonl');
  assert.equal(text.includes('"turn_context"'), false);
  const [ev] = parseCodexRollout(text, 'x');
  assert.equal(ev.model, null);
  assert.equal(ev.verified, true);
  assert.equal(ev.file, '/Users/dev/demo/src/greet.js');
  assert.equal(ev.prompt, 'Add a greet helper in src/greet.js');
});

test('a result that wraps "Success." in "Exit code: 0 / Wall time / Output:" counts as success', () => {
  const patch = '*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch\n';
  const text = [
    JSON.stringify({ timestamp: '2026-12-28T05:00:00.000Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'p1', input: patch } }),
    JSON.stringify({ timestamp: '2026-12-28T05:00:01.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'p1', output: 'Exit code: 0\nWall time: 0 seconds\nOutput:\nSuccess. Updated the following files:\nA a.txt\n' } }),
  ].join('\n');
  const events = parseCodexRollout(text, 'x');
  assert.equal(events.length, 1);
  assert.equal(events[0].verified, false, 'no harness record of the changes, so the patch text is used');
});

test('item_completed FileChange: update hunks give the lines that landed, with new-file positions and hunk numbers', () => {
  const diff = '@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n@@ -10,2 +10,4 @@\n j\n+k\n+l\n m\n';
  const item = { type: 'FileChange', id: 'u1', status: 'completed', changes: { '/r/f.js': { type: 'update', unified_diff: diff, move_path: null } } };
  const text = [
    JSON.stringify({ timestamp: '2026-12-28T05:00:00.000Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'u1', input: '*** Begin Patch\n*** Update File: f.js\n@@\n-b\n+B\n*** End Patch' } }),
    JSON.stringify({ timestamp: '2026-12-28T05:00:01.000Z', type: 'event_msg', payload: { type: 'item_completed', item } }),
  ].join('\n');
  const [ev] = parseCodexRollout(text, 'x');
  assert.equal(ev.verified, true);
  assert.equal(ev.file, '/r/f.js');
  assert.deepEqual(ev.added.map((a) => [a.text, a.block, a.pos]), [['B', 0, 2], ['k', 1, 11], ['l', 1, 12]]);
});

test('item_completed FileChange with a failed or declined status is dropped even if the output text is a success', () => {
  const mk = (status) => [
    JSON.stringify({ timestamp: '2026-12-28T05:00:00.000Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'f1', input: '*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch' } }),
    JSON.stringify({ timestamp: '2026-12-28T05:00:01.000Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', id: 'f1', status, changes: { '/r/a.txt': { type: 'add', content: 'hi\n' } } } } }),
    JSON.stringify({ timestamp: '2026-12-28T05:00:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'f1', output: 'Success. Updated the following files:\nA a.txt\n' } }),
  ].join('\n');
  assert.equal(parseCodexRollout(mk('completed'), 'x').length, 1);
  assert.deepEqual(parseCodexRollout(mk('failed'), 'x'), []);
  assert.deepEqual(parseCodexRollout(mk('declined'), 'x'), []);
});

test('apply_patch typed into a shell tool is read as a patch when only the call and its result exist', () => {
  const cmd = "cd sub && apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: n.js\n+one\n*** End Patch\nEOF";
  const text = [
    JSON.stringify({ timestamp: '2026-12-28T05:00:00.000Z', type: 'session_meta', payload: { id: 's', cwd: '/r' } }),
    JSON.stringify({ timestamp: '2026-12-28T05:00:01.000Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'sp', arguments: JSON.stringify({ cmd }) } }),
    JSON.stringify({ timestamp: '2026-12-28T05:00:02.000Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'sp', output: 'Wall time: 0.0000 seconds\nOutput:\nExit code: 0\nWall time: 0 seconds\nOutput:\nSuccess. Updated the following files:\nA n.js\n' } }),
  ].join('\n');
  const [ev] = parseCodexRollout(text, 'x');
  assert.equal(ev.file, '/r/sub/n.js');
  assert.deepEqual(texts(ev), ['one']);
  assert.equal(ev.verified, false);
});

test('a heredoc whose result shows no exit status at all is dropped; exit 0 and "running" are kept', () => {
  const run = (output) => parseCodexRollout([
    JSON.stringify({ timestamp: '2026-12-28T05:00:00.000Z', type: 'session_meta', payload: { id: 's', cwd: '/r' } }),
    JSON.stringify({ timestamp: '2026-12-28T05:00:01.000Z', type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'h', arguments: JSON.stringify({ cmd: "cat > o.txt <<'EOF'\nx\nEOF" }) } }),
    JSON.stringify({ timestamp: '2026-12-28T05:00:02.000Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'h', output } }),
  ].join('\n'), 'x').length;
  assert.equal(run('unsupported call: exec_command'), 0);
  assert.equal(run('aborted by user after 0.1s'), 0);
  assert.equal(run('Chunk ID: a1\nWall time: 0.0 seconds\nProcess exited with code 0\nOriginal token count: 0\nOutput:\n'), 1);
  assert.equal(run('Exit code: 0\nWall time: 0.0 seconds\nOutput:\n'), 1);
  assert.equal(run('Chunk ID: a1\nWall time: 1.0 seconds\nProcess running with session ID 5\nOriginal token count: 0\nOutput:\n'), 1);
  assert.equal(run('Chunk ID: a1\nWall time: 0.0 seconds\nProcess exited with code 0\nOriginal token count: 4\nOutput:\nProcess exited with code 9\n'), 1, 'only the header counts');
  assert.equal(run('Exit code: 2\nWall time: 0.0 seconds\nOutput:\n'), 0);
});

// ---- loading from a Codex home --------------------------------------------------------------

const withHome = (fn) => {
  const home = mkdtempSync(join(tmpdir(), 'agentblame-codex-'));
  try { return fn(home); } finally { rmSync(home, { recursive: true, force: true }); }
};
const rolloutName = (n) => `rollout-2026-12-28T00-0${n}-00-0197a00${n}-5b2c-7d4e-8f10-00000000000${n}.jsonl`;
const put = (path, text) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };

test('loadCodexEvents reads sessions/ and the sibling archived_sessions/', () => withHome((home) => {
  put(join(home, 'sessions/2026/12/28', rolloutName(1)), fixture('real-fork.jsonl'));
  put(join(home, 'archived_sessions', rolloutName(2)), fixture('real-agents-md.jsonl'));
  const events = loadCodexEvents(join(home, 'sessions'), { cache: false });
  assert.deepEqual(events.map((e) => e.toolUseId).sort(), ['call_agents_add', 'call_fork_add']);
}));

test('loadCodexEvents on a directory not named sessions does not wander into a sibling', () => withHome((home) => {
  put(join(home, 'archived_sessions', rolloutName(2)), fixture('real-fork.jsonl'));
  put(join(home, 'custom', rolloutName(1)), fixture('real-agents-md.jsonl'));
  assert.deepEqual(loadCodexEvents(join(home, 'custom'), { cache: false }).map((e) => e.toolUseId), ['call_agents_add']);
}));

test('loadCodexEvents ignores files that are not rollouts', () => withHome((home) => {
  put(join(home, 'sessions', 'notes.jsonl'), fixture('real-fork.jsonl'));
  put(join(home, 'sessions', 'rollout-x.json'), fixture('real-fork.jsonl'));
  assert.deepEqual(loadCodexEvents(join(home, 'sessions'), { cache: false }), []);
}));

test('a legacy fork that copies its parent history does not produce the same event twice', () => withHome((home) => {
  const parent = fixture('add-file.jsonl');
  // The fork starts with its own session_meta, then replays the parent's lines.
  const own = JSON.stringify({ timestamp: '2026-05-01T11:00:00.000Z', type: 'session_meta', payload: { id: '0196f0a1-ffff-7b3a-9d1e-2f4a5b6c7d8e', cwd: '/Users/dev/demo', forked_from_id: '0196f0a1-7c2e-7b3a-9d1e-2f4a5b6c7d8e' } });
  put(join(home, 'sessions/2026/05/01', 'rollout-2026-05-01T10-00-00-0196f0a1-7c2e-7b3a-9d1e-2f4a5b6c7d8e.jsonl'), parent);
  put(join(home, 'sessions/2026/05/01', 'rollout-2026-05-01T11-00-00-0196f0a1-ffff-7b3a-9d1e-2f4a5b6c7d8e.jsonl'), `${own}\n${parent}`);
  const events = loadCodexEvents(join(home, 'sessions'), { cache: false });
  assert.equal(events.length, 1);
  assert.equal(events[0].sessionId, '0196f0a1-7c2e-7b3a-9d1e-2f4a5b6c7d8e', 'the original file wins');
}));

test('a copied history keeps the original session id: only the first session_meta of a file is its own', () => {
  const own = JSON.stringify({ timestamp: '2026-05-01T11:00:00.000Z', type: 'session_meta', payload: { id: 'fork-id', cwd: '/Users/dev/demo' } });
  const [ev] = parseCodexRollout(`${own}\n${fixture('add-file.jsonl')}`, 'x');
  assert.equal(ev.sessionId, 'fork-id');
});

const haveZstd = typeof zlib.zstdCompressSync === 'function';

test('loadCodexEvents reads a .jsonl.zst rollout, and prefers the plain file while both exist', { skip: !haveZstd }, () => withHome((home) => {
  const dir = join(home, 'sessions/2026/12/28');
  put(join(dir, `${rolloutName(1)}.zst`), zlib.zstdCompressSync(Buffer.from(fixture('real-fork.jsonl'))));
  assert.deepEqual(loadCodexEvents(join(home, 'sessions'), { cache: false }).map((e) => e.toolUseId), ['call_fork_add']);
  put(join(dir, rolloutName(1)), fixture('real-fork.jsonl'));
  assert.equal(loadCodexEvents(join(home, 'sessions'), { cache: false }).length, 1);
}));

test('a corrupt .jsonl.zst yields nothing instead of throwing', { skip: !haveZstd }, () => withHome((home) => {
  put(join(home, 'sessions', `${rolloutName(1)}.zst`), 'not zstd');
  assert.deepEqual(loadCodexEvents(join(home, 'sessions'), { cache: false }), []);
}));

test('without zstd support, compressed rollouts are skipped with exactly one stderr warning', () => withHome((home) => {
  put(join(home, 'sessions', `${rolloutName(1)}.zst`), 'xx');
  put(join(home, 'sessions', `${rolloutName(2)}.zst`), 'xx');
  put(join(home, 'sessions', rolloutName(3)), fixture('real-fork.jsonl'));
  const writes = [];
  const orig = process.stderr.write;
  process.stderr.write = (chunk) => { writes.push(String(chunk)); return true; };
  let events;
  try { events = loadCodexEvents(join(home, 'sessions'), { cache: false, zstd: false }); } finally { process.stderr.write = orig; }
  assert.equal(events.length, 1, 'the plain rollout still loads');
  assert.equal(writes.length, 1);
  assert.match(writes[0], /2 compressed Codex rollout/);
}));
