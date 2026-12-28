import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadOpencodeEvents, opencodeDb } from '../src/sources/opencode.js';

// Test databases are built from invented rows. The reader choice here only decides how they are
// written; the loader under test still picks its own reader unless a test forces one.
const nodeSqlite = (() => {
  const emit = process.emitWarning;
  process.emitWarning = function (w, ...rest) {
    if (/SQLite/.test(String(w?.message ?? w))) return;
    return emit.call(this, w, ...rest);
  };
  try {
    return process.getBuiltinModule?.('node:sqlite') ?? null;
  } catch {
    return null;
  } finally {
    process.emitWarning = emit;
  }
})();
const hasCli = (() => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();
const SKIP_NO_READER = nodeSqlite || hasCli ? false : 'needs Node 22.13+ (node:sqlite) or the sqlite3 command';
const SKIP_BOTH = nodeSqlite && hasCli ? false : 'needs both node:sqlite and the sqlite3 command';

const T = 1_767_000_000_000;

const SCHEMA = `
CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, fork_session_id TEXT, time_created INTEGER);
CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, time_created INTEGER);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
`;

function lit(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  const text = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return `'${text.replace(/'/g, "''")}'`;
}

function row(table, o) {
  const keys = Object.keys(o);
  return `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((k) => lit(o[k])).join(', ')});`;
}

const v2s = (id, o = {}) => row('session_v2', {
  id, parent_id: o.parent ?? null, directory: o.dir, fork_session_id: o.fork ?? null, time_created: o.created ?? T,
});
const v2m = (id, session, type, seq, time, data) => row('session_message', {
  id, session_id: session, type, seq, time_created: time, time_updated: time, data,
});
const v2p = (messageId, session, ordinal, callId, data) => row('session_part', {
  message_id: messageId, session_id: session, ordinal, type: 'tool', call_id: callId, time_created: T, time_updated: T, data,
});
const v1s = (id, o = {}) => row('session', {
  id, parent_id: o.parent ?? null, directory: o.dir, time_created: o.created ?? T,
});
const v1m = (id, session, time, data) => row('message', { id, session_id: session, time_created: time, time_updated: time, data });
const v1p = (id, messageId, session, time, data) => row('part', {
  id, message_id: messageId, session_id: session, time_created: time, time_updated: time, data,
});

// A completed tool item in the v2 shape (content[] of an assistant message).
const v2tool = (id, name, input, metadata = {}, extra = {}) => ({
  type: 'tool', id, name, state: { status: 'completed', input, metadata }, time: { created: T + 5 }, ...extra,
});
// The same call in the v1 part shape.
const v1tool = (callID, tool, input, metadata = {}, start = T + 5) => ({
  type: 'tool', callID, tool, state: { status: 'completed', input, metadata, time: { start, end: start + 1 } },
});

function tmp() {
  return mkdtempSync(join(tmpdir(), 'agentblame-opencode-'));
}

function buildDb(file, sql) {
  if (nodeSqlite) {
    const con = new nodeSqlite.DatabaseSync(file);
    try {
      con.exec(sql);
    } finally {
      con.close();
    }
  } else {
    execFileSync('sqlite3', [file], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] });
  }
}

function captureStderr(fn) {
  const chunks = [];
  const write = process.stderr.write;
  process.stderr.write = (c) => {
    chunks.push(String(c));
    return true;
  };
  try {
    return { result: fn(), err: chunks.join('') };
  } finally {
    process.stderr.write = write;
  }
}

const rel = (e) => ({ file: e.file, texts: e.added.map((a) => a.text) });

test('opencodeDb honours an absolute OPENCODE_DB, else XDG_DATA_HOME, else ~/.local/share', () => {
  assert.equal(opencodeDb({ OPENCODE_DB: '/abs/x.db' }), '/abs/x.db');
  assert.equal(opencodeDb({ OPENCODE_DB: 'rel.db', XDG_DATA_HOME: '/xdg' }), '/xdg/opencode/opencode.db');
  assert.equal(opencodeDb({}), join(homedir(), '.local/share', 'opencode', 'opencode.db'));
});

test('a missing database gives [] and no warning', () => {
  const d = tmp();
  try {
    const { result, err } = captureStderr(() => loadOpencodeEvents(join(d, 'nope.db')));
    assert.deepEqual(result, []);
    assert.equal(err, '');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('a corrupt database file gives [] and exactly one warning line', () => {
  const d = tmp();
  try {
    const file = join(d, 'opencode.db');
    writeFileSync(file, 'this is not a sqlite database\n'.repeat(200));
    const { result, err } = captureStderr(() => loadOpencodeEvents(file));
    assert.deepEqual(result, []);
    const lines = err.split('\n').filter((l) => l.startsWith('agentblame:'));
    assert.equal(lines.length, 1, err);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('progress is advanced once for the database', () => {
  const d = tmp();
  try {
    const file = join(d, 'opencode.db');
    writeFileSync(file, 'x');
    const calls = [];
    captureStderr(() => loadOpencodeEvents(file, { progress: { add: (n) => calls.push(['add', n]), tick: () => calls.push(['tick']) } }));
    assert.deepEqual(calls, [['add', 1], ['tick']]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('v2 edit: files[] diff gives verified lines at the hunk positions', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const diff = [
      'Index: src/hello.js',
      '===================================================================',
      '--- src/hello.js',
      '+++ src/hello.js',
      '@@ -3,4 +3,5 @@',
      ' function hi() {',
      '-  return 1;',
      '+  return 2;',
      '+  // done',
      ' }',
      '@@ -20,1 +22,2 @@',
      ' tail',
      '+added at end',
      '',
    ].join('\n');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v2s('S1', { dir: repo }),
      v2m('mu', 'S1', 'user', 1, T + 1, { text: 'add greeting' }),
      v2m('ma', 'S1', 'assistant', 2, T + 5, {
        model: { id: 'model-a', providerID: 'p' },
        content: [
          { type: 'text', text: 'ok' },
          v2tool('call_1', 'edit', { path: 'src/hello.js', oldString: 'x', newString: 'y' }, {
            files: [{ file: 'src/hello.js', status: 'modified', patch: diff }],
          }),
        ],
      }),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], {
      source: 'opencode',
      sessionId: 'S1',
      ts: T + 5,
      model: 'model-a',
      prompt: 'add greeting',
      promptTs: T + 1,
      transcript: file,
      tool: 'edit',
      toolUseId: 'call_1',
      subagent: false,
      userModified: false,
      file: join(repo, 'src/hello.js'),
      added: [
        { text: '  return 2;', block: 0, pos: 4 },
        { text: '  // done', block: 0, pos: 5 },
        { text: 'added at end', block: 1, pos: 23 },
      ],
      verified: true,
    });
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('v1 edit with metadata.filediff is verified and takes the part time', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v1s('V1', { dir: repo }),
      v1m('m1', 'V1', T + 1, { role: 'user' }),
      v1p('p1', 'm1', 'V1', T + 1, { type: 'text', text: 'v1 prompt' }),
      v1m('m2', 'V1', T + 2, { role: 'assistant', modelID: 'model-b' }),
      v1p('p2', 'm2', 'V1', T + 2, v1tool('call_v1', 'edit', { filePath: join(repo, 'a.js'), oldString: 'a', newString: 'b' }, {
        filediff: { file: join(repo, 'a.js'), patch: '@@ -1,1 +1,2 @@\n keep\n+new line\n' },
      }, T + 9)),
    ].join('\n'));
    const [e] = loadOpencodeEvents(file);
    assert.equal(e.sessionId, 'V1');
    assert.equal(e.model, 'model-b');
    assert.equal(e.prompt, 'v1 prompt');
    assert.equal(e.promptTs, T + 1);
    assert.equal(e.ts, T + 9);
    assert.equal(e.verified, true);
    assert.equal(e.file, join(repo, 'a.js'));
    assert.deepEqual(e.added, [{ text: 'new line', block: 0, pos: 2 }]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('a failed tool state is never counted', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    const failed = {
      type: 'tool', id: 'call_bad', name: 'edit',
      state: { status: 'error', input: { path: 'x.js', oldString: 'a', newString: 'b' }, error: { type: 'tool.execution', message: 'could not find oldString' } },
      time: { created: T + 5 },
    };
    buildDb(file, SCHEMA + [
      v2s('S1', { dir: repo }),
      v2m('ma', 'S1', 'assistant', 1, T + 5, { content: [failed, v2tool('call_ok', 'write', { path: 'ok.js', content: 'hi\n' })] }),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    assert.deepEqual(events.map((e) => e.toolUseId), ['call_ok']);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('write and multiedit without metadata: unverified lines, created files verified', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v2s('S1', { dir: repo }),
      v2m('ma', 'S1', 'assistant', 1, T + 5, {
        content: [
          v2tool('call_w', 'write', { path: 'notes.md', content: 'one\ntwo\n' }),
          v2tool('call_c', 'write', { path: 'made.md', content: 'fresh\n' }, { exists: false }),
          v2tool('call_m', 'multiedit', {
            path: 'm.js',
            edits: [{ oldString: 'a', newString: 'b' }, { oldString: 'c', newString: 'd\ne' }],
          }),
        ],
      }),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    const w = events.find((e) => e.toolUseId === 'call_w');
    assert.equal(w.verified, false);
    assert.deepEqual(w.added, [{ text: 'one', block: 0, pos: 0 }, { text: 'two', block: 0, pos: 1 }]);
    assert.equal(events.find((e) => e.toolUseId === 'call_c').verified, true);
    const m = events.find((e) => e.toolUseId === 'call_m');
    assert.equal(m.file, join(repo, 'm.js'));
    assert.equal(m.verified, false);
    assert.deepEqual(m.added, [
      { text: 'b', block: 0, pos: 0 },
      { text: 'd', block: 1, pos: 0 },
      { text: 'e', block: 1, pos: 1 },
    ]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('apply_patch fallback follows a move and counts an added file', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const patchText = [
      '*** Begin Patch',
      '*** Update File: src/a.js',
      '*** Move to: src/b.js',
      '@@',
      '-old',
      '+new',
      '*** Add File: src/c.js',
      '+one',
      '*** End Patch',
    ].join('\n');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v2s('S1', { dir: repo }),
      v2m('ma', 'S1', 'assistant', 1, T + 5, {
        content: [v2tool('call_p', 'apply_patch', { patchText })],
      }),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    assert.deepEqual(events.map(rel), [
      { file: join(repo, 'src/b.js'), texts: ['new'] },
      { file: join(repo, 'src/c.js'), texts: ['one'] },
    ]);
    assert.ok(events.every((e) => e.tool === 'apply_patch' && e.verified === false));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('bash heredoc counts only when the exit code is 0', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v2s('S1', { dir: repo }),
      v2m('ma', 'S1', 'assistant', 1, T + 5, {
        content: [
          v2tool('call_ok', 'bash', { command: "cat > out.txt <<'EOF'\nalpha\nbeta\nEOF", workdir: 'nested' }, { exit: 0 }),
          v2tool('call_fail', 'bash', { command: "cat > bad.txt <<'EOF'\nnope\nEOF", workdir: 'nested' }, { exit: 1 }),
        ],
      }),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    assert.equal(events.length, 1);
    assert.equal(events[0].toolUseId, 'call_ok');
    assert.equal(events[0].file, join(repo, 'nested', 'out.txt'));
    assert.equal(events[0].verified, false);
    assert.deepEqual(events[0].added.map((a) => a.text), ['alpha', 'beta']);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('subagent: prompt is the parent prompt in force when it started, agentTask is its own text', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v2s('P', { dir: repo }),
      v2m('mp1', 'P', 'user', 1, T + 1, { text: 'parent prompt A' }),
      v2m('mp2', 'P', 'assistant', 2, T + 2, { content: [] }),
      v2m('mp3', 'P', 'user', 3, T + 100, { text: 'parent prompt B' }),
      v2s('C', { dir: repo, parent: 'P', created: T + 50 }),
      v2m('mc1', 'C', 'user', 1, T + 50, { text: 'find the bug' }),
      v2m('mc2', 'C', 'assistant', 2, T + 60, {
        content: [v2tool('call_c', 'edit', { path: 'lib/x.js', oldString: 'bug', newString: 'fix' })],
      }),
    ].join('\n'));
    const [e] = loadOpencodeEvents(file);
    assert.equal(e.sessionId, 'C');
    assert.equal(e.subagent, true);
    assert.equal(e.prompt, 'parent prompt A');
    assert.equal(e.promptTs, T + 1);
    assert.equal(e.agentTask, 'find the bug');
    assert.equal(e.file, join(repo, 'lib/x.js'));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('subagent of a subagent walks up to the grandparent prompt; a parent loop does not hang', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v2s('P', { dir: repo }),
      v2m('mp1', 'P', 'user', 1, T + 1, { text: 'grandparent prompt' }),
      // C has no user message before G starts, so G must look past C to P.
      v2s('C', { dir: repo, parent: 'P', created: T + 50 }),
      v2m('mc1', 'C', 'assistant', 1, T + 50, { content: [] }),
      v2s('G', { dir: repo, parent: 'C', created: T + 60 }),
      v2m('mg1', 'G', 'user', 1, T + 60, { text: 'grandchild task' }),
      v2m('mg2', 'G', 'assistant', 2, T + 61, { content: [v2tool('call_g', 'write', { path: 'g.txt', content: 'hi\n' })] }),
      // Two sessions that name each other as parent.
      v2s('X', { dir: repo, parent: 'Y' }),
      v2m('mx', 'X', 'assistant', 1, T + 1, { content: [v2tool('call_x', 'write', { path: 'x.txt', content: 'x\n' })] }),
      v2s('Y', { dir: repo, parent: 'X' }),
      v2m('my', 'Y', 'assistant', 1, T + 1, { content: [v2tool('call_y', 'write', { path: 'y.txt', content: 'y\n' })] }),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    const g = events.find((e) => e.toolUseId === 'call_g');
    assert.equal(g.prompt, 'grandparent prompt');
    assert.equal(g.agentTask, 'grandchild task');
    assert.equal(events.length, 3);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('a forked session repeats the parent tool call, which is counted once', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v2s('F1', { dir: repo, created: T }),
      v2m('u1', 'F1', 'user', 1, T + 1, { text: 'fork prompt' }),
      v2m('a1', 'F1', 'assistant', 2, T + 2, { content: [v2tool('call_fork', 'edit', { path: 'f.js', oldString: 'a', newString: 'b' })] }),
      v2s('F2', { dir: repo, created: T + 1000, fork: 'F1' }),
      v2m('u2', 'F2', 'user', 1, T + 1001, { text: 'fork prompt' }),
      v2m('a2', 'F2', 'assistant', 2, T + 1002, { content: [
        v2tool('call_fork', 'edit', { path: 'f.js', oldString: 'a', newString: 'b' }),
        v2tool('call_new', 'edit', { path: 'g.js', oldString: 'a', newString: 'c' }),
      ] }),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    assert.deepEqual(events.map((e) => [e.toolUseId, e.sessionId]), [['call_fork', 'F1'], ['call_new', 'F2']]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('a v1 session copied into v2 is read once, from v2; a v1-only session is still read', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    const copied = { path: join(repo, 'old.js'), oldString: '', newString: 'line' };
    buildDb(file, SCHEMA + [
      v1s('ses_old', { dir: repo }),
      v1m('m_old1', 'ses_old', T + 1, { role: 'user' }),
      v1p('p_old1', 'm_old1', 'ses_old', T + 1, { type: 'text', text: 'old prompt' }),
      v1m('m_old2', 'ses_old', T + 2, { role: 'assistant', modelID: 'model-old' }),
      v1p('p_old2', 'm_old2', 'ses_old', T + 2, v1tool('call_old', 'edit', { filePath: copied.path, oldString: '', newString: 'line' })),
      v2s('ses_old', { dir: repo }),
      v2m('sm_u', 'ses_old', 'user', 1, T + 1, { text: 'old prompt' }),
      v2m('sm_a', 'ses_old', 'assistant', 2, T + 2, { model: { id: 'model-old' }, content: [v2tool('call_old', 'edit', copied)] }),
      v1s('ses_v1', { dir: repo, created: T + 500 }),
      v1m('m_v1', 'ses_v1', T + 501, { role: 'assistant', modelID: 'model-v1' }),
      v1p('p_v1', 'm_v1', 'ses_v1', T + 501, v1tool('call_v1', 'write', { filePath: join(repo, 'v1.js'), content: 'v1 line\n' })),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    assert.deepEqual(events.map((e) => [e.toolUseId, e.sessionId]), [['call_old', 'ses_old'], ['call_v1', 'ses_v1']]);
    assert.equal(events[0].model, 'model-old');
    assert.equal(events[0].prompt, 'old prompt');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('relative paths resolve against the session directory, absolute ones are kept', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v2s('S1', { dir: repo }),
      v2m('ma', 'S1', 'assistant', 1, T + 5, {
        content: [
          v2tool('call_rel', 'edit', { path: 'rel/file.js', oldString: '', newString: 'a' }, {
            files: [{ file: 'rel/file.js', status: 'added', patch: '@@ -0,0 +1 @@\n+a\n' }],
          }),
          v2tool('call_abs', 'write', { path: join(d, 'elsewhere.txt'), content: 'b\n' }),
        ],
      }),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    assert.equal(events.find((e) => e.toolUseId === 'call_rel').file, join(repo, 'rel/file.js'));
    assert.equal(events.find((e) => e.toolUseId === 'call_abs').file, join(d, 'elsewhere.txt'));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('session_part tool items are read like content items', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v2s('S1', { dir: repo }),
      v2m('ma', 'S1', 'assistant', 1, T + 5, { content: [] }),
      v2p('ma', 'S1', 0, 'call_part', v2tool('call_part', 'write', { path: 'part.txt', content: 'from part\n' })),
      // An errored part is dropped like an errored content item.
      v2p('ma', 'S1', 1, 'call_bad', { type: 'tool', id: 'call_bad', name: 'write', state: { status: 'error', input: { path: 'bad.txt', content: 'x' } } }),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    assert.deepEqual(events.map((e) => [e.toolUseId, e.file]), [['call_part', join(repo, 'part.txt')]]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('a row with missing or odd fields does not crash the loader', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v2s('S1', { dir: repo }),
      v2m('ma', 'S1', 'assistant', 1, T + 5, {
        content: [
          'a bare string item',
          { type: 'tool', name: 'edit', state: { status: 'completed' } },
          { type: 'tool', id: 'call_null', name: 'write', state: { status: 'completed', input: null, metadata: null } },
          v2tool('call_ok', 'write', { path: 'ok.txt', content: 'fine\n' }),
        ],
      }),
      v2m('mu', 'S1', 'user', 2, T + 6, { text: '' }),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    assert.deepEqual(events.map((e) => e.toolUseId), ['call_ok']);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('both readers give the same events', { skip: SKIP_BOTH }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    buildDb(file, SCHEMA + [
      v2s('P', { dir: repo }),
      v2m('mp1', 'P', 'user', 1, T + 1, { text: 'top' }),
      v2s('C', { dir: repo, parent: 'P', created: T + 50 }),
      v2m('mc1', 'C', 'user', 1, T + 50, { text: 'sub task' }),
      v2m('mc2', 'C', 'assistant', 2, T + 60, {
        content: [v2tool('call_c', 'write', { path: 'c.txt', content: 'c1\nc2\n' })],
      }),
      v1s('V1', { dir: repo }),
      v1m('m1', 'V1', T + 1, { role: 'user' }),
      v1p('p1', 'm1', 'V1', T + 1, { type: 'text', text: 'v1 prompt' }),
      v1m('m2', 'V1', T + 2, { role: 'assistant', modelID: 'model-b' }),
      v1p('p2', 'm2', 'V1', T + 2, v1tool('call_v1', 'edit', { filePath: join(repo, 'a.js'), oldString: 'x', newString: 'y\nz' })),
    ].join('\n'));
    const viaNode = loadOpencodeEvents(file, { sqlite: 'node' });
    const viaCli = loadOpencodeEvents(file, { sqlite: 'cli' });
    // Sessions come out oldest first (V1 at T, the subagent at T+50); the parent has no tool calls.
    assert.deepEqual(viaNode.map((e) => e.toolUseId), ['call_v1', 'call_c']);
    assert.deepEqual(viaCli, viaNode);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('rows still in the WAL are seen while a writer connection stays open', { skip: nodeSqlite ? false : 'needs node:sqlite to hold a writer open' }, () => {
  const d = tmp();
  const file = join(d, 'opencode.db');
  const repo = join(d, 'repo');
  const writer = new nodeSqlite.DatabaseSync(file);
  try {
    writer.exec('PRAGMA journal_mode = WAL');
    writer.exec(SCHEMA + [
      v2s('S1', { dir: repo }),
      v2m('ma', 'S1', 'assistant', 1, T + 5, { content: [v2tool('call_wal', 'write', { path: 'wal.txt', content: 'w\n' })] }),
    ].join('\n'));
    assert.ok(statSync(`${file}-wal`).size > 0, 'the rows should still be in the WAL');
    const events = loadOpencodeEvents(file);
    assert.deepEqual(events.map((e) => e.toolUseId), ['call_wal']);
  } finally {
    writer.close();
    rmSync(d, { recursive: true, force: true });
  }
});

test('a v1-only database (no v2 tables) is read', { skip: SKIP_NO_READER }, () => {
  const d = tmp();
  try {
    const repo = join(d, 'repo');
    const file = join(d, 'opencode.db');
    buildDb(file, `
CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, time_created INTEGER);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
` + [
      v1s('only', { dir: repo }),
      v1m('m1', 'only', T + 1, { role: 'assistant', modelID: 'model-x' }),
      v1p('p1', 'm1', 'only', T + 1, v1tool('call_only', 'write', { filePath: join(repo, 'o.txt'), content: 'o\n' })),
    ].join('\n'));
    const events = loadOpencodeEvents(file);
    assert.deepEqual(events.map((e) => [e.toolUseId, e.model, e.file]), [['call_only', 'model-x', join(repo, 'o.txt')]]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// Run in a child process so the test can replace process.getBuiltinModule and the warning state
// without touching this test runner.
test('the SQLite ExperimentalWarning is dropped while loading node:sqlite; other warnings pass', { skip: nodeSqlite ? false : 'needs node:sqlite' }, () => {
  const d = tmp();
  try {
    const file = join(d, 'x.db');
    writeFileSync(file, 'x');
    const loader = new URL('../src/sources/opencode.js', import.meta.url).href;
    const script = `
      const real = process.getBuiltinModule;
      const emitBefore = process.emitWarning;
      process.getBuiltinModule = function (name) {
        process.emitWarning('SQLite is an experimental feature and might change at any time', 'ExperimentalWarning');
        process.emitWarning('keep me please', 'UserWarning');
        return real.call(this, name);
      };
      const { loadOpencodeEvents } = await import(${JSON.stringify(loader)});
      loadOpencodeEvents(${JSON.stringify(file)}, { sqlite: 'node' });
      console.log('restored=' + (process.emitWarning === emitBefore));
    `;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    assert.match(r.stderr, /keep me please/);
    assert.doesNotMatch(r.stderr, /SQLite is an experimental/);
    assert.match(r.stdout, /restored=true/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('with neither reader, one line names what is needed and the result is []', () => {
  const d = tmp();
  try {
    const file = join(d, 'x.db');
    writeFileSync(file, 'x');
    const loader = new URL('../src/sources/opencode.js', import.meta.url).href;
    const script = `
      const { loadOpencodeEvents } = await import(${JSON.stringify(loader)});
      console.log(JSON.stringify(loadOpencodeEvents(${JSON.stringify(file)}, { sqlite: 'cli' })));
    `;
    // An empty PATH means the sqlite3 command cannot be found.
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { PATH: '/nonexistent' } });
    assert.equal(r.stdout.trim(), '[]');
    assert.equal(r.stderr.trim(), 'agentblame: cannot read the OpenCode log (needs Node 22.13 or newer, or the sqlite3 command)');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
