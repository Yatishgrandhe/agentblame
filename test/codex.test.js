import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCodexRollout, parsePatch } from '../src/sources/codex.js';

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
  assert.equal(ev.verified, false);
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
