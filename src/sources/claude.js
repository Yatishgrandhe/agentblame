import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { splitLines } from '../normalize.js';
import { cachedTranscript } from '../cache.js';
import { walkJsonl } from './walk.js';
import { bringsInForeignContent, scanShell } from './shell.js';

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
 * Project dirs that can hold sessions touching `roots` (one path or several,
 * for a repo and its worktrees): sessions started in a root itself, in a
 * parent of it, or in a subdirectory/worktree under it. Both the path as given
 * and its macOS /private-less form are considered.
 */
export function projectDirsFor(claudeDir, roots) {
  let names;
  try {
    names = readdirSync(claudeDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch { return []; }
  const list = Array.isArray(roots) ? roots : [roots];
  const encs = [...new Set(list.filter(Boolean).flatMap((r) => [r, r.replace(/^\/private(?=\/)/, '')]).map(encodeProjectDir))];
  return names
    .filter((D) => encs.some((enc) => D === enc || enc.startsWith(`${D}-`) || D.startsWith(`${enc}-`)))
    .map((D) => join(claudeDir, D));
}

/**
 * @param {object} [opts]
 * @param {string} [opts.root]     repo root; limits the walk to matching project dirs
 * @param {string[]} [opts.extraRoots] other checkouts of the same repo (git worktrees), searched too
 * @param {boolean} [opts.deep]    walk every project dir regardless of `root`
 * @param {boolean} [opts.cache]   read/write the per-transcript cache
 * @param {object} [opts.progress] reporter with add(n) / tick()
 */
export function loadClaudeEvents(claudeDir, { root, extraRoots = [], deep = false, cache = true, progress } = {}) {
  const dirs = !root || deep ? [claudeDir] : projectDirsFor(claudeDir, [root, ...extraRoots]);
  const files = [...new Set(dirs.flatMap((d) => [...walkJsonl(d)]))];
  progress?.add(files.length);
  const perFile = [];
  for (const file of files) {
    const parsed = cachedTranscript(file, (text, f) => parseClaudeTranscript(text, f, { links: true }), {
      cache, parseLines: (lines, f) => parseLines(lines, f, { links: true }),
    });
    const events = [], links = [];
    for (const e of parsed) (e.link ? links : events).push(e);
    perFile.push({ file, events, links });
    progress?.tick();
  }
  return resolveSessions(perFile);
}

const WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write']);
const SPAWN_TOOLS = new Set(['Agent', 'Task']);
const TOOL_HINT = /"name":"(?:Edit|Write|MultiEdit|Bash|Agent|Task)"/;
// Who typed a user line. Anything else (task notifications, other agents, hooks) is not a prompt.
const PERSON_ORIGINS = new Set(['human']);

/**
 * @param {string} text  the transcript
 * @param {string} [transcriptPath]
 * @param {object} [opts]
 * @param {boolean} [opts.links] also emit `{ link }` records used to tie sessions together
 *   (see resolveSessions). They are not events; loadClaudeEvents removes them.
 */
export function parseClaudeTranscript(text, transcriptPath = '<memory>', opts = {}) {
  return parseLines(text.split('\n'), transcriptPath, opts);
}

/** The parser proper, over any iterable of lines, so that a transcript too big for one string can be streamed. */
export function parseLines(rawLines, transcriptPath = '<memory>', { links = false } = {}) {
  const pending = new Map(); // tool_use id -> call info
  const events = [];
  const linkRecords = [];
  let prompt = null;
  let promptTs = null;
  const subagent = /\/subagents\//.test(transcriptPath);
  const timeline = []; // every prompt that became current, in order: how a subagent's start time finds its parent's prompt
  let selfTs = null; // a subagent file's first line: when its parent started it
  const setPrompt = (p, t) => {
    prompt = p;
    promptTs = t;
    if (links && !subagent) timeline.push({ prompt: p, promptTs: t });
  };

  for (const raw of rawLines) {
    if (!raw) continue;
    // Prefilter: skip lines that cannot change any state below. Every line we
    // need carries one of the literal markers checked here.
    if (raw.startsWith('{"type":"api-request')) continue;
    if (links && raw.startsWith('{"type":"derived-from"')) {
      try {
        const d = JSON.parse(raw);
        linkRecords.push({ link: 'derived', sessionId: d.sessionId, ancestors: (d.sessions || []).map((s) => s?.id).filter(Boolean) });
      } catch { /* a malformed record is only a lost hint */ }
      continue;
    }
    const isUser = raw.includes('"type":"user"');
    const isAssistant = raw.includes('"type":"assistant"');
    // Prompts typed while the agent works are queued, and are logged as attachments, not user lines.
    const isQueued = !isUser && !isAssistant && !subagent && raw.includes('"queued_command"') && raw.includes('"type":"attachment"');
    if (!isUser && !isAssistant && !isQueued) continue;
    let want = isQueued;
    if (isAssistant && raw.includes('"tool_use"') && TOOL_HINT.test(raw)) want = true;
    // Prompt candidates are always parsed, however large: a pasted prompt over 200k chars still sets the prompt.
    if (isUser) want = want || (raw.includes('"tool_result"') ? referencesPending(raw, pending) : true);
    if (!want) continue;

    let d;
    try { d = JSON.parse(raw); } catch { continue; }
    const ts = Date.parse(d.timestamp) || null;

    if (isQueued) {
      const a = d.attachment;
      if (a?.type !== 'queued_command' || !isTypedByPerson(a)) continue;
      const p = promptText(a.prompt);
      if (p) setPrompt(p, Date.parse(d.timestamp ?? a.timestamp) || null);
      continue;
    }

    const msg = d.message;
    if (!msg) continue;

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
      if (links && subagent && selfTs == null && !d.isMeta) selfTs = ts;
      if (d.isMeta) continue;
      // A compaction summary is the harness talking, not the person; it must not replace the real prompt.
      if (d.isCompactSummary || d.isVisibleInTranscriptOnly) continue;
      if (d.origin && !PERSON_ORIGINS.has(d.origin.kind)) continue;
      const p = promptText(content);
      if (p) setPrompt(p, ts);
      continue;
    }

    if (d.type === 'assistant' && Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (b?.type !== 'tool_use') continue;
        if (links && SPAWN_TOOLS.has(b.name)) linkRecords.push({ link: 'spawn', toolUseId: b.id, prompt, promptTs });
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

  if (subagent) {
    // The prompt a subagent sees is its parent's brief, not the person's. Keep it apart; the
    // person's prompt is attached by resolveSessions once the parent session is known.
    for (const e of events) { e.agentTask = e.prompt; e.promptSource = 'agent'; e.agentId = agentIdOf(transcriptPath); }
    if (links && selfTs) linkRecords.push({ link: 'self', ts: selfTs });
  } else if (links && timeline.length) linkRecords.push({ link: 'prompts', list: timeline });
  return linkRecords.length ? events.concat(linkRecords) : events;
}

function referencesPending(raw, pending) {
  for (const m of raw.matchAll(/"tool_use_id":"([^"]+)"/g)) if (pending.has(m[1])) return true;
  return false;
}

/** Was this queued_command typed by a person at the keyboard? Notifications, peer agents and reminders are not. */
function isTypedByPerson(a) {
  if (a.isMeta || a.textNotTyped) return false;
  if (a.origin) return PERSON_ORIGINS.has(a.origin.kind) && (a.commandMode === undefined || a.commandMode === 'prompt');
  // No origin: only a prompt the local terminal recorded as typed there. Harness rows say nothing about who wrote them.
  return a.commandMode === 'prompt' && a.rowSource === 'local';
}

const NOT_A_PROMPT = /^<(system-reminder|task-notification|local-command-stdout|local-command-caveat|bash-input|bash-stdout|bash-stderr|ci-monitor-event|agent-message|cross-session-message|relay)\b/;

function promptText(content) {
  let s = '';
  if (typeof content === 'string') s = content;
  else if (Array.isArray(content)) s = content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
  // The harness prepends reminders to a person's text, in the same message, as a block of its own.
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!s) return null;
  if (NOT_A_PROMPT.test(s)) return null;
  if (s.startsWith('[Request interrupted')) return null;
  const cmd = s.match(/<command-name>([^<]*)<\/command-name>(?:[\s\S]*?<command-args>([^<]*)<\/command-args>)?/);
  if (cmd) s = `${cmd[1]} ${cmd[2] || ''}`.trim();
  return s;
}

/**
 * `toolUseResult.bashEditDiff` is Claude Code's own account of which files a Bash
 * command changed, found by comparing the working tree before and after. From real
 * logs: `files` holds up to a few files with their hunks, `moreFiles` counts the
 * rest, and `changedLines[i]` ({ added, removed }) matches `files[i]` when moreFiles is 0. A hunk is always
 * complete, and a created file's hunk is its whole content. `unavailable`, `shared`
 * and `screened` mean the comparison was not clean (another process was changing
 * the tree, or it could not be made), so the files named may not be this command's.
 * Anything this function cannot vouch for returns no file.
 */
function trustedDiffFiles(bed, command) {
  if (!bed || bed.unavailable || bed.shared || bed.screened) return [];
  if (!Array.isArray(bed.files)) return [];
  if (bringsInForeignContent(command)) return []; // git checkout/pull/merge...: the text is someone else's
  const out = [];
  const aligned = Array.isArray(bed.changedLines) && bed.changedLines.length === bed.files.length;
  bed.files.forEach((f, i) => {
    if (!f || typeof f.filePath !== 'string' || f.deleted) return;
    const hunks = Array.isArray(f.hunks) ? f.hunks : [];
    if (!hunks.length) return; // created or changed, but the diff does not say how
    const added = addedFromHunks(hunks);
    if (!added.length) return;
    // changedLines lines up with files only when nothing was left out (moreFiles is 0): the order differs otherwise.
    const stated = aligned ? bed.changedLines[i] : null;
    if (stated && typeof stated.added === 'number' && stated.added !== added.length) return; // hunks cut short
    out.push({ filePath: f.filePath, added });
  });
  return out;
}

function eventsFromCall(call, result, meta) {
  const base = {
    source: 'claude', sessionId: call.sessionId, ts: call.ts, model: call.model, prompt: call.prompt,
    promptTs: call.promptTs, transcript: meta.transcriptPath, tool: call.tool, toolUseId: call.id,
    subagent: meta.subagent, userModified: !!result?.userModified,
  };

  if (call.tool === 'Bash') {
    const command = call.input.command;
    // sed -i and other in-place edits of existing files carry a diff (bashEditDiff), which is verified.
    const files = trustedDiffFiles(result?.bashEditDiff, command);
    const out = files.map((f) => ({ ...base, file: f.filePath, added: f.added, verified: true }));
    // Files created by a heredoc (`cat > f <<'EOF'`) get no diff, so read the command. Unverified:
    // the body is what was written, but nothing on disk confirmed it.
    const covered = new Set(files.map((f) => normPath(f.filePath)));
    // A background command reports success at once, and an interrupted one may have stopped early:
    // only a write that nothing before it could prevent is certain.
    const background = !!call.input.run_in_background || result?.backgroundTaskId !== undefined;
    const interrupted = result?.interrupted === true;
    if (typeof command === 'string' && command.includes('<<') && !interrupted) {
      for (const w of scanShell(command, call.cwd, homedir()).writes) {
        if (covered.has(normPath(w.file)) || (background && !w.lead)) continue;
        const skip = new Set(w.unsure);
        const added = w.body.flatMap((text, i) => (skip.has(i) ? [] : [{ text, block: 0, pos: i }]));
        if (added.length) out.push({ ...base, file: w.file, added, verified: false });
      }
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

  // Fallback for older transcripts and for subagents, whose results carry no toolUseResult (only a
  // "has been updated successfully" line): use the tool input. A successful Edit put new_string on disk
  // and a successful Write put content there. Unchanged lines a Write re-emits are filtered later by git history.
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

// ---------------------------------------------------------------------------
// Tying the files of one session together. Done after the per-file parse so the
// cache stays valid per file: every input below is read from other files' parse
// results, never baked into a file's own cache entry.
// ---------------------------------------------------------------------------

/** `<project>/<session>.jsonl` -> the session id; `<project>/<session>/subagents/**` -> the same id. */
function sessionIdOfPath(file) {
  const i = file.indexOf('/subagents/');
  return basename(i >= 0 ? file.slice(0, i) : file).replace(/\.jsonl$/, '');
}

function sessionKeyOfPath(file) {
  const i = file.indexOf('/subagents/');
  return i >= 0 ? file.slice(0, i) : file.replace(/\.jsonl$/, '');
}

function agentIdOf(file) {
  const m = /agent-([^/]+)\.jsonl$/.exec(file);
  return m ? m[1] : null;
}

/**
 * 1. Drop events a resumed or forked session copied from the session it grew out of.
 *    Such a file repeats the earlier lines, same tool_use ids and all; counting them
 *    again would credit the same edit to a second session.
 * 2. Give subagent events the person's prompt (the parent's brief goes to `agentTask`).
 */
function resolveSessions(perFile) {
  const kept = dedupe(perFile);
  const spawns = new Map(); // session key -> Map(toolUseId -> { prompt, promptTs, file, main })
  const timelines = new Map(); // session key -> the main file's prompts, in order
  const startedAt = new Map(); // subagent file -> time of its first line
  for (const { file, links } of perFile) {
    const key = sessionKeyOfPath(file);
    const main = !file.includes('/subagents/');
    for (const l of links) {
      if (l.link === 'spawn') {
        if (!spawns.has(key)) spawns.set(key, new Map());
        spawns.get(key).set(l.toolUseId, { prompt: l.prompt, promptTs: l.promptTs, file, main });
      } else if (l.link === 'prompts' && main) timelines.set(key, l.list);
      else if (l.link === 'self') startedAt.set(file, l.ts);
    }
  }

  const metaCache = new Map();
  const metaOf = (file) => {
    if (!metaCache.has(file)) {
      let m = null;
      try { m = JSON.parse(readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')); } catch { /* no meta file */ }
      metaCache.set(file, m);
    }
    return metaCache.get(file);
  };
  // Follow the chain of spawns up to the session's main file, where the prompt is a person's.
  const personPrompt = (file, seen = new Set()) => {
    if (seen.has(file) || seen.size > 8) return null;
    seen.add(file);
    const key = sessionKeyOfPath(file);
    const toolUseId = metaOf(file)?.toolUseId;
    const s = toolUseId && spawns.get(key)?.get(toolUseId);
    if (s) {
      if (s.main) return s.prompt ? s : null;
      const up = personPrompt(s.file, seen);
      if (up) return up;
    }
    // No spawn record (a workflow's agents, or a meta file that is gone): the prompt in effect when the agent started.
    const t0 = startedAt.get(file), list = timelines.get(key);
    if (!list || !t0) return null;
    let at = null;
    for (const p of list) { if (p.promptTs != null && p.promptTs <= t0) at = p; else if (p.promptTs > t0) break; }
    return at;
  };

  const events = [];
  const memo = new Map();
  for (const { file, events: evs } of kept) {
    const isSub = file.includes('/subagents/');
    let person;
    if (isSub && evs.length) {
      if (!memo.has(file)) memo.set(file, personPrompt(file));
      person = memo.get(file);
    }
    for (const ev of evs) {
      if (isSub && person) events.push({ ...ev, prompt: person.prompt, promptTs: person.promptTs, promptSource: 'person' });
      else events.push(ev);
    }
  }
  return events;
}

/**
 * Remove writes that a resumed or forked session copied from the session it grew out of.
 * Tool_use ids are unique, so two files holding the same (toolUseId, file) is a copy; but
 * the second file only counts as the copy when something says so: its lines still name
 * the session of the other file, or its own `derived-from` record lists that session as an
 * ancestor. Two unrelated files that happen to repeat an id (a hand-made fixture) are both kept.
 */
function dedupe(perFile) {
  const ancestors = new Map(); // session id -> Set of the session ids it derives from
  for (const { file, links } of perFile) {
    for (const l of links) {
      if (l.link !== 'derived') continue;
      // The record's own sessionId is usually the file's session; when it is another one, it is the source.
      const own = sessionIdOfPath(file);
      const set = ancestors.get(own) || new Set();
      for (const a of l.ancestors) set.add(a);
      if (l.sessionId && l.sessionId !== own) set.add(l.sessionId);
      ancestors.set(own, set);
    }
  }
  const isAncestor = (a, b, depth = 0) => { // is session a an ancestor of session b?
    const up = ancestors.get(b);
    if (!up || depth > 20) return false;
    if (up.has(a)) return true;
    for (const x of up) if (isAncestor(a, x, depth + 1)) return true;
    return false;
  };
  const sidOf = perFile.map((pf) => sessionIdOfPath(pf.file));
  const resumed = perFile.map((pf) => pf.links.some((l) => l.link === 'derived'));
  // Is candidate c a copy of candidate o?
  const copyOf = (c, o) => {
    const cs = sidOf[c.fi], os = sidOf[o.fi];
    if (c.ev.sessionId !== cs && c.ev.sessionId === os) return true; // foreign lines naming the original's session
    if (cs === os) return false;
    if (isAncestor(os, cs)) return true;
    // A resumed session's record can name only itself. Identical tool_use ids still mean one file
    // copied the other, and the file that says it was resumed is the later one.
    return resumed[c.fi] && !resumed[o.fi];
  };

  const groups = new Map();
  perFile.forEach((pf, fi) => {
    for (const ev of pf.events) {
      if (!ev.toolUseId) continue;
      const k = `${ev.toolUseId}\0${normPath(ev.file)}`;
      const g = groups.get(k);
      if (g) g.push({ fi, ev }); else groups.set(k, [{ fi, ev }]);
    }
  });
  const drop = new Set();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    for (const c of g) if (g.some((o) => o !== c && copyOf(c, o) && !copyOf(o, c))) drop.add(c.ev);
  }
  if (!drop.size) return perFile;
  return perFile.map((pf) => ({ ...pf, events: pf.events.filter((e) => !drop.has(e)) }));
}
