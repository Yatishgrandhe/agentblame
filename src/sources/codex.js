import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import * as zlib from 'node:zlib';
import { heredocWrites } from './shell.js';
import { splitLines } from '../normalize.js';
import { cachedTranscript } from '../cache.js';

/**
 * Experimental: parse Codex CLI rollouts ($CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl).
 *
 * Checked against logs written by the real codex-cli 0.180.0 (see test/fixtures/codex/README.md),
 * and against openai/codex at tag rust-v0.180.0 for the paths that binary cannot be made to take.
 *
 * Files: sessions/YYYY/MM/DD/rollout-<utc>-<thread id>.jsonl, and archived_sessions/rollout-*.jsonl
 * (flat) after `codex archive`. With the (default off) local_thread_store_compression feature a
 * rollout older than seven days becomes rollout-*.jsonl.zst next to where it was.
 *
 * Every line is { timestamp, type, payload }. 0.180.0 writes new threads in "paginated" history
 * mode (session_meta.payload.history_mode) and older versions wrote "legacy". The two differ in
 * what finishes a tool call:
 *   paginated: event_msg item_completed with item FileChange (changes, status) or CommandExecution
 *              (exit_code), keyed by the model's call_id. A fork holds only its new lines and
 *              points at its parent (forked_from_id); a resume appends to the same file.
 *   legacy:    event_msg patch_apply_end (call_id, success, status, changes). exec_command_end is
 *              never persisted. A fork copies the parent's lines.
 * Both carry `changes`: { <abs path>: add{content} | delete{content} | update{unified_diff, move_path} },
 * which is what the harness says landed on disk, so those events are `verified: true`.
 *
 * The model's own call lines are the fallback when no such event exists:
 *   - apply_patch is a freeform tool: response_item custom_tool_call, patch text in payload.input.
 *     Its custom_tool_call_output reads "Exit code: 0\nWall time: ...\nOutput:\nSuccess. Updated the
 *     following files:\n..." on success and "apply_patch verification failed: ..." or
 *     "patch rejected: ..." otherwise.
 *   - Shell commands are function_call exec_command with JSON arguments { cmd, workdir, ... }, and
 *     the output holds "Process exited with code N". A command that outlives yield_time_ms answers
 *     "Process running with session ID N" and finishes in a later write_stdin result.
 *   - `apply_patch <<'EOF'` typed into exec_command is intercepted by the harness and applied as a
 *     patch (it gets a FileChange item with the exec call's id).
 *
 * Prompts: a user-role message counts only if the harness marked it user-authored
 * (internal_chat_message_metadata_passthrough.content_item_kinds has a "user.*" kind), or, for logs
 * without that metadata, if it does not start with a known harness wrapper.
 */

// Bump the namespace when the emitted events change, so stale parse caches are not reused.
const CACHE_NAMESPACE = 'codex-v3\0';

// User-role text the harness injects. It is context, not something the user asked for. Used only
// when the message has no content_item_kinds metadata (logs written before 0.18x).
const CONTEXT_PREFIXES = [
  '# AGENTS.md instructions',
  '<environment_context>',
  '<user_shell_command>',
  '<turn_aborted>',
  '<subagent_notification>',
  '<agent_message_board_notification>',
  '<codex_internal_context',
  '<goal_context>',
  '<hook_prompt',
  '<skill>',
  // The summary a local compaction puts in place of the history it replaced.
  'Another language model started to solve this problem',
  // Older rollouts stored harness warnings as user messages.
  'Warning: The maximum number of unified exec processes',
  'Warning: apply_patch was requested via',
  'Warning: Your account was flagged',
];

const SHELL_TOOLS = new Set(['exec_command', 'shell', 'shell_command', 'container.exec']);
const ROLLOUT_NAME = /^rollout-.+\.jsonl(\.zst)?$/;

export function loadCodexEvents(root, { cache = true, progress, zstd = hasZstd() } = {}) {
  const files = rolloutFiles(root, zstd);
  progress?.add(files.length);
  const events = [];
  const seen = new Set();
  for (const file of files) {
    for (const ev of cachedTranscript(file, parseFor(file), { cache, namespace: CACHE_NAMESPACE })) {
      // A legacy fork copies its parent's lines, so the same call can appear in two files.
      // Files are in creation order, so the original wins.
      const key = ev.toolUseId && `${ev.toolUseId}\0${ev.file}\0${ev.added.length}\0${ev.added[0]?.text}`;
      if (key) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      events.push(ev);
    }
    progress?.tick();
  }
  return events;
}

/**
 * Rollouts under `root` (the sessions directory), oldest first, plus the sibling
 * archived_sessions directory when `root` is a standard `<codex home>/sessions`.
 */
function rolloutFiles(root, zstd) {
  const dirs = [root];
  if (basename(root) === 'sessions') dirs.push(join(dirname(root), 'archived_sessions'));
  const found = new Map(); // base name without .zst -> path; a plain file wins while a rollout changes form
  let zstSkipped = 0;
  for (const dir of dirs) {
    for (const file of walkRollouts(dir, 0)) {
      const compressed = file.endsWith('.zst');
      if (compressed && !zstd) { zstSkipped++; continue; }
      const key = basename(compressed ? file.slice(0, -4) : file);
      if (!found.has(key) || !compressed) found.set(key, file);
    }
  }
  if (zstSkipped) {
    process.stderr.write(`agentblame: skipped ${zstSkipped} compressed Codex rollout(s) (.jsonl.zst); reading them needs Node 22.15 or newer\n`);
  }
  // rollout-<utc timestamp>-<id>: name order is creation order, so a fork's parent comes first.
  return [...found.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, p]) => p);
}

function* walkRollouts(dir, depth) {
  if (depth > 5) return;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walkRollouts(p, depth + 1);
    else if (e.isFile() && ROLLOUT_NAME.test(e.name)) yield p;
  }
}

function hasZstd() {
  return typeof zlib.zstdDecompressSync === 'function';
}

function parseFor(file) {
  if (!file.endsWith('.zst')) return parseCodexFile;
  // cachedTranscript hands over the file as utf8 text, which is useless for zstd; read it again.
  return (_text, path) => {
    let text;
    try { text = zlib.zstdDecompressSync(readFileSync(path)).toString('utf8'); } catch { return []; }
    return parseCodexFile(text, path);
  };
}

function parseCodexFile(text, file) {
  if (!text.includes('*** Begin Patch') && !text.includes('<<')) return [];
  return parseCodexRollout(text, file);
}

export function parseCodexRollout(text, transcriptPath = '<memory>') {
  let cwd = null, model = null, sessionId = null, prompt = null, promptTs = null;
  let subagent = false, sawMeta = false;
  const calls = [];                 // { kind, callId, name, ts, cwd, model, prompt, promptTs, patch?, command?, workdir? }
  const outputs = new Map();        // call_id -> output text
  const landed = new Map();         // call_id -> { ok, changes, ts }  from patch_apply_end / item_completed FileChange
  const execDone = new Map();       // call_id -> exit code, from item_completed CommandExecution
  const owners = new Map();         // unified exec session id -> call_id of the command that started it
  const polls = new Map();          // write_stdin call_id -> session id
  const finalOutput = new Map();    // call_id -> output of the poll that saw the process exit
  const seenCalls = new Set();

  for (const raw of text.split('\n')) {
    if (!raw) continue;
    let d;
    try { d = JSON.parse(raw); } catch { continue; }
    if (!d || typeof d !== 'object') continue;
    const p = d.payload && typeof d.payload === 'object' ? d.payload : {};
    const ts = Date.parse(d.timestamp) || null;

    if (d.type === 'session_meta') {
      // The first session_meta is the file's own. Later ones are copied from an ancestor.
      if (sawMeta) continue;
      sawMeta = true;
      cwd = p.cwd || cwd;
      sessionId = p.id || p.session_id || sessionId;
      subagent = p.thread_source === 'subagent' || (!!p.source && typeof p.source === 'object' && 'subagent' in p.source);
      continue;
    }
    if (d.type === 'turn_context') { cwd = p.cwd || cwd; model = p.model || model; continue; }

    if (d.type === 'event_msg') {
      if (p.type === 'patch_apply_end' && p.call_id) {
        landed.set(p.call_id, { ok: p.success === true || p.status === 'completed', changes: p.changes, ts, cwd, model, prompt, promptTs });
      } else if (p.type === 'item_completed' && p.item && typeof p.item === 'object') {
        const it = p.item;
        if (it.type === 'FileChange' && it.id) landed.set(it.id, { ok: it.status === 'completed', changes: it.changes, ts, cwd, model, prompt, promptTs });
        else if (it.type === 'CommandExecution' && it.id && Number.isInteger(it.exit_code)) execDone.set(it.id, it.exit_code);
      }
      continue;
    }
    if (d.type !== 'response_item') continue;

    if (p.type === 'message' && p.role === 'user') {
      const t = userText(p);
      if (t) { prompt = t; promptTs = ts; }
      continue;
    }

    if (p.type === 'custom_tool_call_output' || p.type === 'function_call_output') {
      if (!p.call_id) continue;
      const out = outputText(p.output);
      outputs.set(p.call_id, out);
      const m = typeof out === 'string' && /Process running with session ID (\d+)/.exec(out);
      if (m) owners.set(m[1], p.call_id);
      const sid = polls.get(p.call_id);
      if (sid !== undefined && owners.has(sid) && typeof out === 'string' && /Process exited with code \d+/.test(out)) {
        finalOutput.set(owners.get(sid), out);
      }
      continue;
    }

    const base = { callId: p.call_id || null, ts, cwd, model, prompt, promptTs };
    if (base.callId) {
      if (seenCalls.has(base.callId)) continue;
      if (['custom_tool_call', 'function_call', 'local_shell_call'].includes(p.type)) seenCalls.add(base.callId);
    }

    if (p.type === 'custom_tool_call' && p.name === 'apply_patch' && typeof p.input === 'string') {
      calls.push({ ...base, kind: 'patch', name: 'apply_patch', patch: p.input });
      continue;
    }

    if (p.type === 'function_call') {
      const args = parseArgs(p.arguments);
      if (p.name === 'write_stdin' && base.callId && args.session_id !== undefined) { polls.set(base.callId, String(args.session_id)); continue; }
      if (p.name === 'apply_patch') {
        const patch = typeof args.input === 'string' ? args.input : typeof p.arguments === 'string' ? p.arguments : null;
        if (patch && patch.includes('*** Begin Patch')) calls.push({ ...base, kind: 'patch', name: 'apply_patch', patch });
        continue;
      }
      if (SHELL_TOOLS.has(p.name)) {
        const command = shellCommand(args);
        if (command && command.includes('<<')) {
          const workdir = typeof args.workdir === 'string' ? args.workdir : null;
          calls.push({ ...base, kind: 'shell', name: p.name, command, workdir: workdir && cwd && !isAbsolute(workdir) ? resolve(cwd, workdir) : workdir });
        }
      }
      continue;
    }

    if (p.type === 'local_shell_call' && p.action && p.action.type === 'exec') {
      const command = Array.isArray(p.action.command) ? p.action.command.at(-1) : null;
      if (typeof command === 'string' && command.includes('<<')) {
        calls.push({ ...base, kind: 'shell', name: 'local_shell', command, workdir: p.action.working_directory || null });
      }
    }
  }

  const events = [];
  const used = new Set();
  for (const c of calls) {
    const out = c.callId ? (finalOutput.get(c.callId) ?? outputs.get(c.callId)) : undefined;
    const common = {
      source: 'codex', sessionId, ts: c.ts, model: c.model, prompt: c.prompt,
      promptTs: c.promptTs, transcript: transcriptPath, tool: c.name, toolUseId: c.callId,
      subagent, userModified: false,
    };

    // The harness's own record of what a patch changed, when there is one.
    const done = c.callId ? landed.get(c.callId) : undefined;
    if (done) {
      used.add(c.callId);
      if (done.ok) for (const f of changesToFiles(done.changes, c.cwd)) events.push({ ...common, file: f.file, added: f.added, verified: true });
      continue;
    }

    if (c.kind === 'patch') {
      // A patch landed only if the harness says so. Anything else (a verification failure,
      // a rejection, an interrupted call, a missing result) is dropped.
      if (!isPatchSuccess(out)) continue;
      for (const f of parsePatch(c.patch)) {
        const file = isAbsolute(f.path) || !c.cwd ? f.path : resolve(c.cwd, f.path);
        events.push({ ...common, file, added: f.added, verified: false });
      }
      continue;
    }

    // `apply_patch <<'EOF'` through the shell tool is a patch, not a file write.
    const viaShell = shellPatch(c.command, c.workdir || c.cwd);
    if (viaShell) {
      if (!isPatchSuccess(out)) continue;
      for (const f of parsePatch(viaShell.patch)) {
        const file = isAbsolute(f.path) || !viaShell.dir ? f.path : resolve(viaShell.dir, f.path);
        events.push({ ...common, file, added: f.added, verified: false });
      }
      continue;
    }

    // Shell heredoc. The harness's CommandExecution item has the exit code; without one, the result
    // text must show a clean exit (or a process still running, whose write has most likely happened).
    // A result that shows neither, such as "unsupported call: shell_command", means nothing ran.
    const exit = c.callId ? execDone.get(c.callId) : undefined;
    const status = exit !== undefined ? exit : exitStatus(out);
    if (status !== 0 && status !== 'running') continue;
    for (const w of heredocWrites(c.command, c.workdir || c.cwd, homedir())) {
      events.push({ ...common, file: w.file, added: w.body.map((text, i) => ({ text, block: 0, pos: i })), verified: false });
    }
  }

  // A completed patch whose call was not read as one (for example `apply_patch` run through a shell
  // command with no heredoc). The harness record is still the truth about what landed.
  for (const [callId, done] of landed) {
    if (used.has(callId) || !done.ok) continue;
    for (const f of changesToFiles(done.changes, done.cwd)) {
      events.push({
        source: 'codex', sessionId, ts: done.ts, model: done.model, prompt: done.prompt, promptTs: done.promptTs,
        transcript: transcriptPath, tool: 'apply_patch', toolUseId: callId, subagent, userModified: false,
        file: f.file, added: f.added, verified: true,
      });
    }
  }
  return events;
}

/**
 * The text of a user-role message that a person wrote, or null. Newer rollouts label each content
 * item (content_item_kinds: "user.text", "environments.environment_context", ...); use that when it
 * lines up with the content, and the known wrappers otherwise.
 */
function userText(p) {
  const content = Array.isArray(p.content) ? p.content : typeof p.content === 'string' ? [{ text: p.content }] : [];
  const kinds = p.internal_chat_message_metadata_passthrough?.content_item_kinds;
  const labelled = Array.isArray(kinds) && kinds.length === content.length;
  const keep = [];
  content.forEach((c, i) => {
    if (!c || typeof c.text !== 'string') return;
    const text = c.text.trim();
    if (!text || isContextMessage(text)) return;
    if (labelled) {
      const kind = typeof kinds[i] === 'string' ? kinds[i] : kinds[i]?.kind ?? '';
      // "unknown" and "" are what the harness itself treats as possibly user-written.
      if (!(kind.startsWith('user.') || kind === 'unknown' || kind === '')) return;
    }
    keep.push(text);
  });
  return keep.length ? keep.join('\n') : null;
}

function isContextMessage(text) {
  return CONTEXT_PREFIXES.some((prefix) => text.startsWith(prefix));
}

// function_call_output.output is a string, or an array of content items.
function outputText(output) {
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) return output.filter((c) => c && typeof c.text === 'string').map((c) => c.text).join('\n');
  return undefined;
}

// The apply_patch result is "Success. Updated the following files:" at the start of a line: the
// harness prefixes "Exit code: 0\nWall time: ...\nOutput:\n" (and, through the shell tool, one more
// wrapper), so it is not at the start of the output.
function isPatchSuccess(out) {
  return typeof out === 'string' && /^Success\. Updated the following files:/m.test(out);
}

// Verified on codex-cli 0.180.0: an exec_command result opens with a short header that has
// "Process exited with code N" (also for a sandbox denial) or "Process running with session ID N".
// Only the header is read, so a program that prints those words cannot change the answer. Older tools
// report "Exit code: N" or JSON with metadata.exit_code (source only). Returns the exit code,
// 'running', or null when the text says neither.
function exitStatus(out) {
  if (typeof out !== 'string') return null;
  const head = out.slice(0, 300);
  let m = /^Process exited with code (\d+)/m.exec(head) || /^Exit code: (\d+)/m.exec(head);
  if (m) return Number(m[1]);
  if (/^Process running with session ID \d+/m.test(head)) return 'running';
  if (out.startsWith('{')) {
    try { const code = JSON.parse(out)?.metadata?.exit_code; if (Number.isInteger(code)) return code; } catch { /* not JSON */ }
  }
  return null;
}

function parseArgs(arguments_) {
  if (arguments_ && typeof arguments_ === 'object') return arguments_;
  if (typeof arguments_ !== 'string') return {};
  try { const v = JSON.parse(arguments_); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

// exec_command carries `cmd`. Other shell tools may carry `command` as a string or an argv
// array such as ["bash", "-lc", "<script>"], where the script is the last element.
function shellCommand(args) {
  if (typeof args.cmd === 'string') return args.cmd;
  if (typeof args.command === 'string') return args.command;
  if (Array.isArray(args.command) && typeof args.command.at(-1) === 'string') return args.command.at(-1);
  return null;
}

/** `[cd DIR &&] apply_patch <<'EOF' ... EOF`, the form the harness intercepts. */
function shellPatch(command, dir) {
  const m = /^\s*(?:cd\s+(\S+)\s*&&\s*)?(?:apply_patch|applypatch)\s+<<-?\s*(['"]?)(\w+)\2[ \t]*\n([\s\S]*?)\n\3[ \t]*\n?$/.exec(command);
  if (!m) return null;
  let where = dir || null;
  if (m[1]) {
    const target = m[1].replace(/^(['"])(.*)\1$/, '$2');
    where = isAbsolute(target) ? target : where ? resolve(where, target) : null;
  }
  return { patch: m[4], dir: where };
}

/** Files from a `changes` map: add{content}, update{unified_diff, move_path}, delete{content}. */
function changesToFiles(changes, cwd) {
  const out = [];
  if (!changes || typeof changes !== 'object') return out;
  for (const [path, ch] of Object.entries(changes)) {
    if (!ch || typeof ch !== 'object') continue;
    const abs = (p) => (isAbsolute(p) || !cwd ? p : resolve(cwd, p));
    if (ch.type === 'add') {
      out.push({ file: abs(path), added: splitLines(ch.content).map((text, i) => ({ text, block: 0, pos: i })) });
    } else if (ch.type === 'update') {
      // A move is reported under the old path with move_path set; the lines now live at the new one.
      out.push({ file: abs(typeof ch.move_path === 'string' && ch.move_path ? ch.move_path : path), added: addedFromUnifiedDiff(ch.unified_diff) });
    }
  }
  return out;
}

function addedFromUnifiedDiff(diff) {
  const out = [];
  if (typeof diff !== 'string') return out;
  let hunk = -1, pos = 0;
  for (const line of diff.split('\n')) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) { hunk++; pos = Number(m[1]); continue; }
    if (hunk < 0) continue; // file headers before the first hunk
    if (line.startsWith('+')) out.push({ text: line.slice(1), block: hunk, pos: pos++ });
    else if (line.startsWith(' ')) pos++;
  }
  return out;
}

export function parsePatch(patch) {
  const files = [];
  let cur = null, block = 0, pos = 0;
  for (const line of patch.split('\n')) {
    const m = line.match(/^\*\*\* (Add|Update) File: (.+)$/);
    if (m) { cur = { path: m[2].trim(), added: [] }; files.push(cur); block = 0; pos = 0; continue; }
    // `*** Move to:` renames the file being updated. Its later hunks belong to the new path.
    const mv = line.match(/^\*\*\* Move to: (.+)$/);
    if (mv) { if (cur) cur.path = mv[1].trim(); continue; }
    // `*** End of File` only anchors the hunk before it; more hunks of the same file may follow.
    if (/^\*\*\* End of File/.test(line)) continue;
    if (/^\*\*\* (Delete File|End Patch)/.test(line)) { cur = null; continue; }
    if (!cur) continue;
    if (line.startsWith('@@')) { block++; continue; }
    if (line.startsWith('+')) cur.added.push({ text: line.slice(1), block, pos: pos++ });
    else pos++;
  }
  return files;
}
