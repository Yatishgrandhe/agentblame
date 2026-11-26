import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { walkJsonl } from './walk.js';
import { heredocWrites } from './shell.js';
import { cachedTranscript } from '../cache.js';

/**
 * Experimental: parse Codex CLI rollouts (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl).
 *
 * Schema, from openai/codex (commit d0b140efb5d326ae481d77aaf40b925226a74cae):
 *   every line is { timestamp, type, payload }, where type is one of
 *   session_meta (payload.cwd, payload.id), turn_context (payload.cwd, payload.model),
 *   response_item (payload is a ResponseItem tagged by payload.type) or event_msg.
 *
 * Edits this source reads:
 *   - apply_patch is a freeform tool, so the call is response_item custom_tool_call
 *     with name "apply_patch" and the patch text in payload.input.
 *   - Its result is response_item custom_tool_call_output with payload.output as a string.
 *     A successful patch starts with "Success. Updated the following files:"; a failed one
 *     starts with an error such as "apply_patch verification failed:". An event_msg
 *     patch_apply_end (persisted by default) also carries `success` and wins when present.
 *   - Shell commands are response_item function_call with name exec_command and JSON
 *     arguments { cmd, workdir }. Their result is function_call_output.
 *
 * Calls are collected in file order and resolved at the end, because the result arrives
 * after the call. Each event captures the cwd, model and prompt in effect at the call.
 */

// Bump the namespace when the emitted events change, so stale parse caches are not reused.
const CACHE_NAMESPACE = 'codex-v2\0';

// User-role messages the harness injects. They are context, not something the user asked for.
const CONTEXT_PREFIXES = [
  '# AGENTS.md instructions',
  '<environment_context>',
  '<user_shell_command>',
  '<turn_aborted>',
];

const PATCH_SUCCESS = 'Success. Updated the following files:';

export function loadCodexEvents(root, { cache = true, progress } = {}) {
  const files = [...walkJsonl(root)];
  progress?.add(files.length);
  const events = [];
  for (const file of files) {
    for (const ev of cachedTranscript(file, parseCodexFile, { cache, namespace: CACHE_NAMESPACE })) events.push(ev);
    progress?.tick();
  }
  return events;
}

function parseCodexFile(text, file) {
  if (!text.includes('*** Begin Patch') && !text.includes('<<')) return [];
  return parseCodexRollout(text, file);
}

export function parseCodexRollout(text, transcriptPath = '<memory>') {
  let cwd = null, model = null, sessionId = null, prompt = null, promptTs = null;
  const calls = [];                 // { kind, callId, name, ts, cwd, model, prompt, promptTs, sessionId, patch?, command?, workdir? }
  const outputs = new Map();        // call_id -> output text
  const patchOutcomes = new Map();  // call_id -> success flag from event_msg patch_apply_end

  for (const raw of text.split('\n')) {
    if (!raw) continue;
    let d;
    try { d = JSON.parse(raw); } catch { continue; }
    if (!d || typeof d !== 'object') continue;
    const p = d.payload && typeof d.payload === 'object' ? d.payload : {};
    const ts = Date.parse(d.timestamp) || null;

    if (d.type === 'session_meta') { cwd = p.cwd || cwd; sessionId = p.id || p.session_id || sessionId; continue; }
    if (d.type === 'turn_context') { cwd = p.cwd || cwd; model = p.model || model; continue; }

    if (d.type === 'event_msg') {
      if (p.type === 'patch_apply_end' && p.call_id) patchOutcomes.set(p.call_id, p.success === true);
      continue;
    }
    if (d.type !== 'response_item') continue;

    if (p.type === 'message' && p.role === 'user') {
      const t = contentText(p.content).trim();
      if (t && !isContextMessage(t)) { prompt = t; promptTs = ts; }
      continue;
    }

    if (p.type === 'custom_tool_call_output' || p.type === 'function_call_output') {
      if (p.call_id) outputs.set(p.call_id, outputText(p.output));
      continue;
    }

    const base = { callId: p.call_id || null, ts, cwd, model, prompt, promptTs, sessionId };

    if (p.type === 'custom_tool_call' && p.name === 'apply_patch' && typeof p.input === 'string') {
      calls.push({ ...base, kind: 'patch', name: 'apply_patch', patch: p.input });
      continue;
    }

    if (p.type === 'function_call') {
      const args = parseArgs(p.arguments);
      if (p.name === 'apply_patch') {
        const patch = typeof args.input === 'string' ? args.input : typeof p.arguments === 'string' ? p.arguments : null;
        if (patch && patch.includes('*** Begin Patch')) calls.push({ ...base, kind: 'patch', name: 'apply_patch', patch });
        continue;
      }
      if (SHELL_TOOLS.has(p.name)) {
        const command = shellCommand(args);
        if (command && command.includes('<<')) {
          calls.push({ ...base, kind: 'shell', name: p.name, command, workdir: typeof args.workdir === 'string' ? args.workdir : null });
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
  for (const c of calls) {
    const out = c.callId ? outputs.get(c.callId) : undefined;
    const common = {
      source: 'codex', sessionId: c.sessionId, ts: c.ts, model: c.model, prompt: c.prompt,
      promptTs: c.promptTs, transcript: transcriptPath, tool: c.name, toolUseId: c.callId,
      subagent: false, userModified: false,
    };

    if (c.kind === 'patch') {
      // A patch landed only if the harness says so. Anything else (a verification failure,
      // a missing result) is dropped.
      const landed = patchOutcomes.has(c.callId) ? patchOutcomes.get(c.callId) : isPatchSuccess(out);
      if (!landed) continue;
      for (const f of parsePatch(c.patch)) {
        const file = isAbsolute(f.path) || !c.cwd ? f.path : resolve(c.cwd, f.path);
        events.push({ ...common, file, added: f.added, verified: false });
      }
      continue;
    }

    // Shell heredoc. Unlike a patch, the result text does not say whether the write landed,
    // so only a missing result or an explicit non-zero exit drops it.
    if (out === undefined || exitFailed(out)) continue;
    for (const w of heredocWrites(c.command, c.workdir || c.cwd, homedir())) {
      events.push({ ...common, file: w.file, added: w.body.map((text, i) => ({ text, block: 0, pos: i })), verified: false });
    }
  }
  return events;
}

const SHELL_TOOLS = new Set(['exec_command', 'shell', 'shell_command']);

function isContextMessage(text) {
  return CONTEXT_PREFIXES.some((prefix) => text.startsWith(prefix));
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c && typeof c.text === 'string').map((c) => c.text).join('\n');
}

// function_call_output.output is a string, or an array of content items.
function outputText(output) {
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) return output.filter((c) => c && typeof c.text === 'string').map((c) => c.text).join('\n');
  return undefined;
}

function isPatchSuccess(out) {
  return typeof out === 'string' && out.startsWith(PATCH_SUCCESS);
}

// Best effort: a non-zero exit is reported as "Process exited with code N" at the start of a line.
function exitFailed(out) {
  return typeof out === 'string' && /^Process exited with code [1-9]/m.test(out);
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

export function parsePatch(patch) {
  const files = [];
  let cur = null, block = 0, pos = 0;
  for (const line of patch.split('\n')) {
    const m = line.match(/^\*\*\* (Add|Update) File: (.+)$/);
    if (m) { cur = { path: m[2].trim(), added: [] }; files.push(cur); block = 0; pos = 0; continue; }
    // `*** Move to:` renames the file being updated. Its later hunks belong to the new path.
    const mv = line.match(/^\*\*\* Move to: (.+)$/);
    if (mv) { if (cur) cur.path = mv[1].trim(); continue; }
    if (/^\*\*\* (Delete File|End Patch|End of File)/.test(line)) { cur = null; continue; }
    if (!cur) continue;
    if (line.startsWith('@@')) { block++; continue; }
    if (line.startsWith('+')) cur.added.push({ text: line.slice(1), block, pos: pos++ });
    else pos++;
  }
  return files;
}
