import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { splitLines } from '../normalize.js';
import { cachedTranscript } from '../cache.js';
import { walkJsonl } from './walk.js';
import { heredocWrites } from './shell.js';

/**
 * Parse Claude Code transcripts (~/.claude/projects/**\/*.jsonl, including
 * subagents/) into write events: "at time T, session S, answering prompt P,
 * added these lines to file F".
 *
 * Precision matters more than recall here, so we prefer the tool *result*
 * (`toolUseResult.structuredPatch`, which records the lines actually added on
 * disk) over the tool *input*, and we drop edits whose result was an error.
 */

/** Claude Code names a session's project dir after its cwd, with every non-alphanumeric char replaced by '-'. */
export function encodeProjectDir(p) {
  return p.replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * Project dirs that can hold sessions touching `root`: sessions started in
 * `root` itself, in a parent of it, or in a subdirectory/worktree under it.
 * Both the path as given and its macOS /private-less form are considered.
 */
export function projectDirsFor(claudeDir, root) {
  let names;
  try {
    names = readdirSync(claudeDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch { return []; }
  const encs = [...new Set([root, root.replace(/^\/private(?=\/)/, '')].map(encodeProjectDir))];
  return names
    .filter((D) => encs.some((enc) => D === enc || enc.startsWith(`${D}-`) || D.startsWith(`${enc}-`)))
    .map((D) => join(claudeDir, D));
}

/**
 * @param {object} [opts]
 * @param {string} [opts.root]     repo root; limits the walk to matching project dirs
 * @param {boolean} [opts.deep]    walk every project dir regardless of `root`
 * @param {boolean} [opts.cache]   read/write the per-transcript cache
 * @param {object} [opts.progress] reporter with add(n) / tick()
 */
export function loadClaudeEvents(claudeDir, { root, deep = false, cache = true, progress } = {}) {
  const dirs = !root || deep ? [claudeDir] : projectDirsFor(claudeDir, root);
  const files = dirs.flatMap((d) => [...walkJsonl(d)]);
  progress?.add(files.length);
  const events = [];
  for (const file of files) {
    for (const ev of cachedTranscript(file, (text, f) => parseClaudeTranscript(text, f), { cache })) events.push(ev);
    progress?.tick();
  }
  return events;
}

const WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write']);
const TOOL_HINT = /"name":"(?:Edit|Write|MultiEdit|Bash)"/;

export function parseClaudeTranscript(text, transcriptPath = '<memory>') {
  const pending = new Map(); // tool_use id -> call info
  const events = [];
  let prompt = null;
  let promptTs = null;
  const subagent = /\/subagents\//.test(transcriptPath);

  for (const raw of text.split('\n')) {
    if (!raw) continue;
    // Prefilter: skip lines that cannot change any state below. Every line we
    // need carries one of the literal markers checked here.
    if (raw.startsWith('{"type":"api-request')) continue;
    const isUser = raw.includes('"type":"user"');
    const isAssistant = raw.includes('"type":"assistant"');
    if (!isUser && !isAssistant) continue;
    let want = false;
    if (isAssistant && raw.includes('"tool_use"') && TOOL_HINT.test(raw)) want = true;
    // Prompt candidates are always parsed, however large: a pasted prompt over 200k chars still sets the prompt.
    if (isUser) want = want || (raw.includes('"tool_result"') ? referencesPending(raw, pending) : true);
    if (!want) continue;

    let d;
    try { d = JSON.parse(raw); } catch { continue; }
    const msg = d.message;
    if (!msg) continue;
    const ts = Date.parse(d.timestamp) || null;

    if (d.type === 'user') {
      const content = msg.content;
      const toolResults = Array.isArray(content) ? content.filter((b) => b && b.type === 'tool_result') : [];
      if (toolResults.length) {
        for (const tr of toolResults) {
          const call = pending.get(tr.tool_use_id);
          if (!call) continue;
          pending.delete(tr.tool_use_id);
          if (tr.is_error) continue; // rejected or failed edit: nothing landed on disk
          events.push(...eventsFromCall(call, d.toolUseResult, { transcriptPath, subagent }));
        }
        continue;
      }
      if (d.isMeta) continue;
      const p = promptText(content);
      if (p) { prompt = p; promptTs = ts; }
      continue;
    }

    if (d.type === 'assistant' && Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (b?.type !== 'tool_use') continue;
        const isWrite = WRITE_TOOLS.has(b.name);
        const isBash = b.name === 'Bash';
        if (!isWrite && !isBash) continue;
        pending.set(b.id, {
          id: b.id, tool: b.name, input: b.input || {}, ts, model: msg.model || d.requestedModel || null,
          sessionId: d.sessionId, cwd: d.cwd, prompt, promptTs,
        });
      }
    }
  }
  return events;
}

function referencesPending(raw, pending) {
  for (const m of raw.matchAll(/"tool_use_id":"([^"]+)"/g)) if (pending.has(m[1])) return true;
  return false;
}

function promptText(content) {
  let s = '';
  if (typeof content === 'string') s = content;
  else if (Array.isArray(content)) s = content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
  s = s.trim();
  if (!s) return null;
  if (/^<(system-reminder|task-notification|local-command-stdout|local-command-caveat)/.test(s)) return null;
  if (s.startsWith('[Request interrupted')) return null;
  const cmd = s.match(/<command-name>([^<]*)<\/command-name>(?:[\s\S]*?<command-args>([^<]*)<\/command-args>)?/);
  if (cmd) s = `${cmd[1]} ${cmd[2] || ''}`.trim();
  return s;
}

function eventsFromCall(call, result, meta) {
  const base = {
    source: 'claude', sessionId: call.sessionId, ts: call.ts, model: call.model, prompt: call.prompt,
    promptTs: call.promptTs, transcript: meta.transcriptPath, tool: call.tool, toolUseId: call.id,
    subagent: meta.subagent, userModified: !!result?.userModified,
  };

  if (call.tool === 'Bash') {
    // sed -i and other in-place edits of existing files carry a diff (bashEditDiff), which is verified.
    const files = Array.isArray(result?.bashEditDiff?.files) ? result.bashEditDiff.files : [];
    const out = files.map((f) => ({ ...base, file: f.filePath, added: addedFromHunks(f.hunks), verified: true }));
    // Files created by a heredoc (`cat > f <<'EOF'`) get no diff, so read the command. Unverified:
    // the body is what was written, but nothing on disk confirmed it.
    const covered = new Set(files.map((f) => normPath(f.filePath)));
    for (const w of heredocWrites(call.input.command, call.cwd, homedir())) {
      if (covered.has(normPath(w.file))) continue;
      out.push({ ...base, file: w.file, added: w.body.map((text, i) => ({ text, block: 0, pos: i })), verified: false });
    }
    return out;
  }

  const file = result?.filePath || call.input.file_path;
  if (!file) return [];

  if (result && Array.isArray(result.structuredPatch) && result.structuredPatch.length) {
    return [{ ...base, file, added: addedFromHunks(result.structuredPatch), verified: true }];
  }
  if (result && result.type === 'create') {
    const lines = splitLines(result.content ?? call.input.content);
    return [{ ...base, file, added: lines.map((text, i) => ({ text, block: 0, pos: i })), verified: true }];
  }

  // Fallback for older transcripts with no structured result: use the tool
  // input. Unchanged lines a Write re-emits are filtered later by git history.
  let lines = [];
  if (call.tool === 'Write') lines = splitLines(call.input.content);
  else if (call.tool === 'Edit') lines = splitLines(call.input.new_string);
  else if (call.tool === 'MultiEdit') lines = (call.input.edits || []).flatMap((e) => splitLines(e.new_string));
  if (result && typeof result.originalFile === 'string') {
    const before = new Set(splitLines(result.originalFile));
    lines = lines.filter((l) => !before.has(l));
  }
  return [{ ...base, file, added: lines.map((text, i) => ({ text, block: 0, pos: i })), verified: false }];
}

/** Compare paths with the macOS /private prefix removed, as relPathFor does. */
function normPath(p) {
  return typeof p === 'string' ? p.replace(/^\/private(?=\/)/, '') : p;
}

function addedFromHunks(hunks) {
  const out = [];
  (hunks || []).forEach((h, hi) => {
    let pos = h.newStart || 0;
    for (const l of h.lines || []) {
      if (l.startsWith('+')) { out.push({ text: l.slice(1), block: hi, pos }); pos++; }
      else if (l.startsWith(' ')) pos++;
    }
  });
  return out;
}
