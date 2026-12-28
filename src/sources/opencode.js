import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { heredocWrites } from './shell.js';
import { parsePatch } from './codex.js';
import { splitLines } from '../normalize.js';

/**
 * Experimental: parse OpenCode's SQLite log (~/.local/share/opencode/opencode.db).
 *
 * The file holds two generations of tables. v2 (session_v2, session_message, session_part) is what
 * opencode 2.x writes. v1 (session, message, part) is what 1.x wrote, and an in-app migration copied
 * it into v2 without rewriting the stored inputs. A session is read from v2 when it has a session_v2
 * row, and from v1 otherwise, so a copied session is counted once.
 *
 * The SQL stays within SQLite 3.39: no `->`, no unixepoch(), no jsonb. opencode's own rule is that
 * SQL must not need a newer SQLite, and the sqlite3 command on older systems is that old.
 *
 * Reads use node:sqlite when Node has it (22.13 and newer), else the sqlite3 command. Both open the
 * file read-only without immutable=1, because a live opencode keeps recent rows in the WAL, and
 * immutable would skip them.
 *
 * Every JSON column is read with json_valid() in a MATERIALIZED CTE before json_extract() runs on it.
 * SQLite does not promise the order of AND terms, so a single WHERE could still hit malformed JSON
 * and fail the whole read.
 */

const NO_READER = 'agentblame: cannot read the OpenCode log (needs Node 22.13 or newer, or the sqlite3 command)';

// Names as v2 writes them (`name`) and v1 (`tool`), plus the names v1 used before the migration
// renamed them (bash, patch). Matched lower-case, since the renames have not been consistent.
const TOOLS = ['edit', 'write', 'multiedit', 'patch', 'apply_patch', 'bash', 'shell'];
const TOOL_SQL = TOOLS.map((t) => `'${t}'`).join(', ');

export function opencodeDb(env = process.env) {
  if (env.OPENCODE_DB && isAbsolute(env.OPENCODE_DB)) return env.OPENCODE_DB;
  return join(env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'opencode', 'opencode.db');
}

export function loadOpencodeEvents(db, { progress, sqlite } = {}) {
  if (!existsSync(db)) return [];
  progress?.add(1);
  let events = [];
  try {
    const reader = openReader(db, sqlite);
    try {
      events = readEvents(reader, db);
    } finally {
      reader.close();
    }
  } catch (err) {
    // One line, and no SQL text or row values: the message is about the reader, not the log.
    const msg = err.noReader ? NO_READER : `agentblame: cannot read the OpenCode log (${firstLine(err.message)})`;
    process.stderr.write(`${msg}\n`);
    events = [];
  }
  progress?.tick();
  return events;
}

/**
 * `force` is 'node' or 'cli' for tests and debugging. Without it, node:sqlite is preferred, and
 * the sqlite3 command is used when Node does not have the module or refuses to open the file.
 */
function openReader(db, force) {
  if (force !== 'cli') {
    const mod = loadNodeSqlite();
    if (mod) {
      try {
        const con = new mod.DatabaseSync(db, { readOnly: true });
        return { all: (sql) => con.prepare(sql).all(), close: () => con.close() };
      } catch (err) {
        if (force === 'node') throw err;
      }
    }
  }
  if (force === 'node') throw noReader();
  return cliReader(db);
}

function loadNodeSqlite() {
  if (typeof process.getBuiltinModule !== 'function') return null;
  // node:sqlite prints an ExperimentalWarning when loaded. That is noise for a user who only asked
  // for a log. Other warnings still pass through, and the original emitWarning is always restored.
  const emit = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type;
    const text = typeof warning === 'string' ? warning : warning?.message;
    if (type === 'ExperimentalWarning' && /SQLite/.test(text ?? '')) return;
    return emit.call(this, warning, ...rest);
  };
  try {
    return process.getBuiltinModule('node:sqlite') ?? null;
  } catch {
    return null;
  } finally {
    process.emitWarning = emit;
  }
}

function cliReader(db) {
  return {
    all(sql) {
      let out;
      try {
        out = execFileSync('sqlite3', ['-readonly', '-json', db, sql], {
          encoding: 'utf8',
          maxBuffer: 1 << 30,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        if (err.code === 'ENOENT') throw noReader();
        throw new Error(firstLine(String(err.stderr || err.message)));
      }
      // sqlite3 -json prints nothing at all for a query with no rows.
      return out.trim() ? JSON.parse(out) : [];
    },
    close() {},
  };
}

function noReader() {
  const err = new Error('no SQLite reader');
  err.noReader = true;
  return err;
}

function readEvents(reader, db) {
  const tables = new Set(reader.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name));
  const has = (...names) => names.every((n) => tables.has(n));
  const v2 = has('session_v2', 'session_message');
  const v1 = has('session', 'message', 'part');
  if (!v2 && !v1) return [];

  const sessions = new Map();
  if (v2) loadV2(reader, sessions, tables.has('session_part'));
  if (v1) {
    // A session that v2 already has is skipped here, so a copied session is read once.
    const old = new Map();
    loadV1(reader, old, sessions);
    for (const [id, s] of old) sessions.set(id, s);
  }
  for (const s of sessions.values()) {
    s.firstTime ??= s.created;
    // Ties keep the SQL order, which is what makes the stable sort meaningful.
    s.entries.sort((a, b) => a.seq - b.seq || a.sub - b.sub);
  }
  return emitEvents(sessions, db);
}

function loadV2(reader, sessions, hasParts) {
  // fork_session_id is read for completeness; forks are deduplicated by tool call, not by lineage.
  for (const r of reader.all('SELECT id, parent_id, directory, fork_session_id, time_created FROM session_v2')) {
    sessions.set(r.id, newSession(r));
  }
  setFirstTimes(reader, sessions, 'session_message');
  for (const r of reader.all(
    `SELECT session_id, id, seq, time_created, json_extract(data, '$.text') AS text
     FROM session_message WHERE type = 'user' AND json_valid(data)`,
  )) {
    addUser(sessions, r.session_id, r.seq, r.time_created, r.text);
  }
  // Assistant rows are read one tool item at a time. The whole data column (which holds every
  // reasoning and text block) is never returned.
  for (const r of reader.all(
    `WITH m AS MATERIALIZED (
       SELECT session_id, id, seq, time_created, data FROM session_message
       WHERE type = 'assistant' AND json_valid(data)),
     c AS MATERIALIZED (
       SELECT m.session_id, m.seq, m.time_created, json_extract(m.data, '$.model.id') AS model,
              j.key AS sub, j.value AS item
       FROM m, json_each(json_extract(m.data, '$.content')) AS j WHERE j.type = 'object')
     SELECT session_id, seq, time_created, model, sub, item FROM c
     WHERE json_extract(item, '$.type') = 'tool'
       AND lower(json_extract(item, '$.name')) IN (${TOOL_SQL})
       AND json_extract(item, '$.state.status') = 'completed'`,
  )) {
    addTool(sessions, r.session_id, r.seq, r.sub, r.time_created, r.model, r.item, null);
  }
  if (hasParts) {
    for (const r of reader.all(
      `WITH m AS MATERIALIZED (
         SELECT id, session_id, seq, time_created, json_extract(data, '$.model.id') AS model
         FROM session_message WHERE type = 'assistant' AND json_valid(data)),
       p AS MATERIALIZED (
         SELECT message_id, ordinal, call_id, data FROM session_part
         WHERE type = 'tool' AND json_valid(data))
       SELECT m.session_id, m.seq, m.time_created, m.model, p.ordinal AS sub, p.call_id, p.data AS item
       FROM p JOIN m ON m.id = p.message_id
       WHERE lower(json_extract(p.data, '$.name')) IN (${TOOL_SQL})
         AND json_extract(p.data, '$.state.status') = 'completed'`,
    )) {
      addTool(sessions, r.session_id, r.seq, r.sub, r.time_created, r.model, r.item, r.call_id);
    }
  }
}

function loadV1(reader, old, v2) {
  for (const r of reader.all('SELECT id, parent_id, directory, time_created FROM session')) {
    if (!v2.has(r.id)) old.set(r.id, newSession(r));
  }
  setFirstTimes(reader, old, 'message');
  // Messages are ordered by message time, then part id. v1 has no seq, so this is the order the
  // prompt rule walks.
  const messages = new Map();
  for (const r of reader.all(
    `WITH mm AS MATERIALIZED (
       SELECT id, session_id, time_created, data FROM message WHERE json_valid(data)),
     m AS MATERIALIZED (
       SELECT id, session_id, time_created FROM mm WHERE json_extract(data, '$.role') = 'user'),
     pp AS MATERIALIZED (
       SELECT id, message_id, time_created, data FROM part WHERE json_valid(data)),
     p AS MATERIALIZED (
       SELECT message_id, id, time_created, data FROM pp
       WHERE json_extract(data, '$.type') = 'text'
         AND json_extract(data, '$.synthetic') IS NOT 1
         AND json_extract(data, '$.ignored') IS NOT 1)
     SELECT m.session_id, m.id AS mid, m.time_created AS mtime, json_extract(p.data, '$.text') AS text
     FROM p JOIN m ON m.id = p.message_id
     ORDER BY m.session_id, m.time_created, p.time_created, p.id`,
  )) {
    // Text parts of one message are one prompt. Parts of a message come out in order, so joining
    // them in arrival order keeps the text as written.
    const msg = messages.get(r.mid) ?? { session_id: r.session_id, time: r.mtime, texts: [] };
    if (typeof r.text === 'string') msg.texts.push(r.text);
    messages.set(r.mid, msg);
  }
  for (const msg of messages.values()) {
    addUser(old, msg.session_id, msg.time, msg.time, msg.texts.join('\n'));
  }
  for (const r of reader.all(
    `WITH mm AS MATERIALIZED (
       SELECT id, session_id, time_created, data FROM message WHERE json_valid(data)),
     m AS MATERIALIZED (
       SELECT id, session_id, time_created, json_extract(data, '$.modelID') AS model
       FROM mm WHERE json_extract(data, '$.role') = 'assistant'),
     pp AS MATERIALIZED (
       SELECT id, message_id, data FROM part WHERE json_valid(data)),
     p AS MATERIALIZED (
       SELECT id, message_id, data FROM pp WHERE json_extract(data, '$.type') = 'tool')
     SELECT m.session_id, m.time_created AS mtime, m.model, p.id AS pid, p.data AS item
     FROM p JOIN m ON m.id = p.message_id
     WHERE lower(json_extract(p.data, '$.tool')) IN (${TOOL_SQL})
       AND json_extract(p.data, '$.state.status') = 'completed'
     ORDER BY m.session_id, m.time_created, p.id`,
  )) {
    addTool(old, r.session_id, r.mtime, 0, r.mtime, r.model, r.item, null);
  }
}

function newSession(r) {
  return {
    id: r.id,
    parentId: r.parent_id || null,
    directory: typeof r.directory === 'string' && r.directory ? r.directory : null,
    created: num(r.time_created),
    firstTime: null,
    entries: [],
  };
}

// The child's first message time decides which parent prompt it was started from.
function setFirstTimes(reader, sessions, table) {
  for (const r of reader.all(`SELECT session_id, MIN(time_created) AS t FROM ${table} GROUP BY session_id`)) {
    const s = sessions.get(r.session_id);
    if (s && num(r.t) != null) s.firstTime = num(r.t);
  }
}

function addUser(map, sid, seq, time, text) {
  const s = map.get(sid);
  if (!s || typeof text !== 'string' || !text.trim()) return;
  s.entries.push({ kind: 'user', seq: num(seq) ?? num(time) ?? 0, sub: 0, time: num(time), text });
}

function addTool(map, sid, seq, sub, time, model, item, callId) {
  const s = map.get(sid);
  if (!s) return;
  s.entries.push({
    kind: 'tool',
    seq: num(seq) ?? num(time) ?? 0,
    sub: num(sub) ?? 0,
    time: num(time),
    model: typeof model === 'string' ? model : null,
    item: parseJson(item),
    callId: typeof callId === 'string' ? callId : null,
  });
}

function emitEvents(sessions, db) {
  // Forks copy their parent's messages, so the same tool call can appear in two sessions. The
  // earlier session wins, which is the original.
  const order = [...sessions.values()].sort((a, b) => (a.created ?? 0) - (b.created ?? 0) || cmp(a.id, b.id));
  const seen = new Set();
  const out = [];
  for (const s of order) {
    const subagent = s.parentId != null;
    const parent = subagent ? inheritedPrompt(sessions, s) : null;
    let own = null;
    for (const e of s.entries) {
      if (e.kind === 'user') {
        own = e;
        continue;
      }
      // A subagent's own prompt is the task it was given. Its prompt for attribution is the
      // parent's prompt, falling back to its own when no ancestor had one.
      const by = parent ?? own;
      for (const ev of toolEvents(e, s)) {
        if (ev.toolUseId != null) {
          const key = `${ev.toolUseId}\0${ev.file}`;
          if (seen.has(key)) continue;
          seen.add(key);
        }
        const event = {
          source: 'opencode',
          sessionId: s.id,
          ts: ev.ts ?? e.time,
          model: e.model,
          prompt: by?.text ?? null,
          promptTs: by?.time ?? null,
          transcript: db,
          tool: ev.tool,
          toolUseId: ev.toolUseId,
          subagent,
          userModified: false,
          file: ev.file,
          added: ev.added,
          verified: ev.verified,
        };
        if (subagent) event.agentTask = own?.text ?? null;
        out.push(event);
      }
    }
  }
  return out;
}

// The latest prompt of the nearest ancestor that had one before the child started. Walks up through
// nested subagents, and stops if the parent chain loops.
function inheritedPrompt(sessions, s) {
  const seen = new Set([s.id]);
  let p = sessions.get(s.parentId);
  while (p && !seen.has(p.id)) {
    seen.add(p.id);
    let found = null;
    if (s.firstTime != null) {
      for (const e of p.entries) {
        if (e.kind === 'user' && e.time != null && e.time <= s.firstTime) found = e;
      }
    }
    if (found) return found;
    p = p.parentId != null ? sessions.get(p.parentId) : undefined;
  }
  return null;
}

function toolEvents(e, s) {
  const item = obj(e.item);
  const tool = String(item.name ?? item.tool ?? '').toLowerCase();
  const state = obj(item.state);
  const input = obj(parseJson(state.input));
  const md = obj(state.metadata);
  const dir = s.directory;
  const toolUseId = item.id ?? item.callID ?? e.callId ?? null;
  const ts = num(item.time?.created) ?? num(state.time?.start) ?? e.time;
  const inputFile = absolute(str(input.path) ?? str(input.filePath), dir);

  let found;
  if (tool === 'bash' || tool === 'shell') {
    found = shellWrites(input, md, dir);
  } else {
    // What the tool recorded as applied is better evidence than the input, so it wins.
    const fromMeta = metadataFiles(md, dir, inputFile);
    found = fromMeta ?? unverifiedWrites(tool, input, inputFile, md, dir);
    if (fromMeta) found = found.map((f) => ({ ...f, verified: true }));
  }
  return found
    .filter((f) => f.file && isAbsolute(f.file))
    .map((f) => ({ tool, toolUseId, ts, file: f.file, added: f.added, verified: !!f.verified }));
}

/**
 * The lines a tool result says landed on disk, one event per file. Returns null when the metadata
 * has no diff at all, so the caller falls back to the input. An empty array means the metadata
 * was there and named nothing to count (for example only deleted files).
 */
function metadataFiles(md, dir, inputFile) {
  if (Array.isArray(md.files)) {
    return md.files.flatMap((f) => {
      const o = obj(f);
      const file = str(o.file);
      const patch = str(o.patch);
      if (o.status === 'deleted' || !file || patch == null) return [];
      return [{ file: absolute(file, dir), added: addedFromUnifiedDiff(patch) }];
    });
  }
  const fd = obj(md.filediff);
  if (str(fd.patch) != null) {
    const file = absolute(str(fd.file) ?? inputFile, dir);
    return file ? [{ file, added: addedFromUnifiedDiff(fd.patch) }] : [];
  }
  if (str(md.diff) != null) {
    return inputFile ? [{ file: inputFile, added: addedFromUnifiedDiff(md.diff) }] : [];
  }
  return null;
}

// Without a tool result, these are what the model asked for. Only a patch that landed is counted,
// and that is decided by the harness's record above, so these are never verified.
function unverifiedWrites(tool, input, inputFile, md, dir) {
  switch (tool) {
    case 'write': {
      if (!inputFile) return [];
      // A file the write created is the one case where the text is known to be the whole file.
      const created = md.exists === false || md.status === 'added';
      return [{ file: inputFile, added: numbered(lines(input.content)), verified: created }];
    }
    case 'edit': {
      if (!inputFile) return [];
      return [{ file: inputFile, added: replacedLines(input.oldString, input.newString) }];
    }
    case 'multiedit': {
      if (!inputFile) return [];
      const added = [];
      (Array.isArray(input.edits) ? input.edits : []).forEach((ed, block) => {
        const o = obj(ed);
        for (const a of replacedLines(o.oldString, o.newString)) added.push({ ...a, block });
      });
      return [{ file: inputFile, added }];
    }
    case 'patch':
    case 'apply_patch':
      return parsePatch(str(input.patchText) ?? '').map((f) => ({ file: absolute(f.path, dir), added: f.added }));
    default:
      return [];
  }
}

// A shell command counts only when the tool says it exited 0. The heredoc scan is the same one the
// Claude and Codex sources use, so a shell write is attributed the same way from every agent.
function shellWrites(input, md, dir) {
  const exit = [md.exit, md.exitCode, md.exit_code].find((v) => v !== undefined);
  if (exit !== 0 && exit !== '0') return [];
  const command = str(input.command);
  if (!command) return [];
  const cwd = absolute(str(input.workdir), dir) ?? dir;
  return heredocWrites(command, cwd, homedir()).map((w) => ({ file: w.file, added: numbered(w.body) }));
}

// Lines of newString that are not also lines of oldString. A line that is in both was moved or
// kept, not written, so it does not count as the edit's new text.
function replacedLines(oldString, newString) {
  const before = new Set(lines(oldString));
  return lines(newString)
    .map((text, pos) => ({ text, block: 0, pos }))
    .filter((a) => !before.has(a.text));
}

function numbered(texts) {
  return texts.map((text, pos) => ({ text, block: 0, pos }));
}

function lines(v) {
  return typeof v === 'string' ? splitLines(v) : [];
}

// Only `+` lines are added. Context lines move the position, `-` lines do not. Headers before the
// first @@ are skipped. After an @@, `--- ` and `+++ ` are ordinary removed and added lines, so a
// line of text that starts with `++` is still counted.
function addedFromUnifiedDiff(diff) {
  const out = [];
  let hunk = -1;
  let pos = 0;
  for (const line of diff.split('\n')) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) {
      hunk++;
      pos = Number(m[1]);
      continue;
    }
    if (hunk < 0) continue;
    if (line.startsWith('+')) out.push({ text: line.slice(1), block: hunk, pos: pos++ });
    else if (line.startsWith('-') || line.startsWith('\\')) continue;
    else pos++;
  }
  return out;
}

function absolute(p, dir) {
  if (p == null) return null;
  return isAbsolute(p) || !dir ? p : resolve(dir, p);
}

function parseJson(v) {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

function obj(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

function str(v) {
  return typeof v === 'string' && v ? v : null;
}

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function firstLine(s) {
  return String(s ?? '').split('\n')[0].trim();
}
