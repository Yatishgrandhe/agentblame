import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadClaudeEvents } from './sources/claude.js';
import { loadCodexEvents } from './sources/codex.js';
import { loadOpencodeEvents, opencodeDb } from './sources/opencode.js';
import { blame, readNotes, worktrees } from './git.js';
import { hash, isTrivial, normalizeLine, similarity, splitLines } from './normalize.js';
import { progressReporter } from './progress.js';

const SLACK_MS = 5 * 60 * 1000; // clock skew between transcript timestamps and git
// Hand-picked before the benchmark existed; not tuned. A token-level alternative was
// tried and rejected on held-out seeds (see docs/BENCHMARK.md, S5).
const FUZZY_THRESHOLD = 0.72;

/**
 * Map an absolute path an agent wrote to a repo-relative path. `others` are the repo's other
 * checkouts (git worktrees, wherever they live); a file in one of them maps to the same path
 * in `root`. The most specific checkout that contains the file decides, so a worktree nested
 * inside `root` is not mistaken for a directory of it.
 */
export function relPathFor(file, root, others = []) {
  const strip = (p) => p.replace(/^\/private(?=\/)/, '');
  const f = strip(file);
  let r = null;
  for (const c of [root, ...others]) {
    const s = strip(c);
    if (f.startsWith(s + '/') && (r === null || s.length > r.length)) r = s;
  }
  if (r === null) return null;
  let rel = f.slice(r.length + 1);
  const wt = rel.match(/^\.(?:claude|codex)\/worktrees\/[^/]+\/(.+)$/) || rel.match(/^\.worktrees\/[^/]+\/(.+)$/);
  if (wt) rel = wt[1];
  return rel;
}

export function loadContext(root, opts = {}) {
  const claudeDir = opts.claudeDir || process.env.AGENTBLAME_CLAUDE_DIR || join(homedir(), '.claude', 'projects');
  const codexDir = opts.codexDir || process.env.AGENTBLAME_CODEX_DIR || join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
  const cache = opts.cache !== false;
  const progress = progressReporter({ enabled: !opts.json && !!process.stderr.isTTY });
  // Other checkouts of this repo: edits made there belong to it, and so do the sessions started there.
  const strip = (p) => p.replace(/^\/private(?=\/)/, '');
  const others = (opts.worktrees ?? worktrees(root).map((w) => w.path)).filter((p) => strip(p) !== strip(root));
  const events = [];
  if (opts.claude !== false) events.push(...loadClaudeEvents(claudeDir, { root, extraRoots: others, deep: !!opts.deep, cache, progress }));
  if (opts.codex !== false) events.push(...loadCodexEvents(codexDir, { cache, progress }));
  if (opts.opencode !== false) events.push(...loadOpencodeEvents(opts.opencodeDb || opencodeDb(), { progress }));
  progress.finish();
  events.push(...(opts.extraEvents || []));
  if (opts.notes !== false) events.push(...notesToEvents(readNotes(root)));
  return buildContext(root, events, { worktrees: others });
}

export function buildContext(root, rawEvents, { worktrees: others = [] } = {}) {
  const events = [];
  for (const ev of rawEvents) {
    const rel = ev.rel || relPathFor(ev.file, root, others);
    if (!rel || !ev.ts) continue;
    events.push({ ...ev, rel, idx: events.length });
  }
  const byHash = new Map();
  const byPath = new Map();
  for (const ev of events) {
    for (const a of ev.added) {
      if (a.text != null && isTrivial(a.text)) continue;
      const h = a.h || hash(normalizeLine(a.text));
      const entry = { ev, text: a.text ?? null, h, block: a.block, pos: a.pos };
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push(entry);
      if (a.text != null) {
        if (!byPath.has(ev.rel)) byPath.set(ev.rel, []);
        byPath.get(ev.rel).push(entry);
      }
    }
  }
  // A loop, not Math.min(...spread): spreading a large array overflows the call stack.
  let coverageStart = Infinity;
  for (const e of events) if (e.ts < coverageStart) coverageStart = e.ts;
  return { root, events, byHash, byPath, coverageStart, trigramCache: new Map() };
}

/**
 * Attribute every line of a file. Each line gets one of:
 *   agent     – an agent wrote it and it survives unchanged (modulo formatting)
 *   modified  – an agent wrote it, a human later edited it
 *   human     – written after transcript coverage began, no agent match
 *   unknown   – predates any transcript we have; we can't say
 *   trivial   – braces/blank lines; excluded from all percentages
 */
export function attributeFile(ctx, rel, { content, blameLines } = {}) {
  const text = content ?? safeRead(join(ctx.root, rel));
  if (text == null) return null;
  const lines = splitLines(text);
  const bl = blameLines === undefined ? blame(ctx.root, rel) : blameLines;
  const now = Date.now();

  const commitTime = (b) => (!b || b.uncommitted ? now : Math.max(b.authorTime || 0, b.committerTime || 0));
  const valid = (entry, b) => entry.ev.ts <= commitTime(b) + SLACK_MS;

  // Pass 1: exact / normalized hash matches.
  const cands = lines.map((line, i) => {
    if (isTrivial(line)) return null;
    const list = ctx.byHash.get(hash(normalizeLine(line))) || [];
    return list.filter((e) => valid(e, bl?.[i]));
  });

  const out = lines.map((line, i) => {
    const b = bl?.[i] || null;
    const base = { line: i + 1, text: line, blame: b };
    if (cands[i] === null) return { ...base, kind: 'trivial' };
    const same = cands[i].filter((e) => e.ev.rel === rel);
    let pick = latest(same);
    let match = pick ? (pick.text === line ? 'exact' : 'normalized') : null;

    // Cross-file matches only count as part of a moved *block* (≥3 consecutive
    // lines from the same agent edit) — a lone `return null` elsewhere is noise.
    if (!pick && cands[i].length) {
      const moved = cands[i].filter((e) => e.ev.rel !== rel && blockSupport(cands, i, e) >= 3);
      pick = latest(moved);
      if (pick) match = 'moved';
    }
    if (pick) {
      const confidence = match === 'exact' ? 'high' : match === 'normalized' ? 'high' : 'medium';
      return { ...base, kind: 'agent', match, confidence, event: pick.ev };
    }

    // Pass 2: fuzzy — agent-written line a human later edited.
    const fz = fuzzyMatch(ctx, rel, line, b, valid);
    if (fz) return { ...base, kind: 'modified', match: 'fuzzy', confidence: fz.sim > 0.85 ? 'medium' : 'low', similarity: Number(fz.sim.toFixed(2)), original: fz.entry.text, event: fz.entry.ev };

    const t = commitTime(b);
    if (t < ctx.coverageStart - SLACK_MS) return { ...base, kind: 'unknown' };
    return { ...base, kind: 'human' };
  });
  return out;
}

function latest(list) {
  let best = null;
  for (const e of list) if (!best || e.ev.ts > best.ev.ts) best = e;
  return best;
}

function blockSupport(cands, i, e) {
  const same = (j) => cands[j]?.some((c) => c.ev.idx === e.ev.idx && c.block === e.block);
  let n = 1;
  for (let j = i - 1; j >= 0 && (cands[j] === null || same(j)); j--) if (cands[j]) n++;
  for (let j = i + 1; j < cands.length && (cands[j] === null || same(j)); j++) if (cands[j]) n++;
  return n;
}

function fuzzyMatch(ctx, rel, line, b, valid) {
  const pool = ctx.byPath.get(rel);
  if (!pool || normalizeLine(line).length < 12) return null;
  let best = null;
  for (const entry of pool) {
    if (!valid(entry, b) || entry.text == null) continue;
    const s = similarity(line, entry.text);
    if (s >= FUZZY_THRESHOLD && (!best || s > best.sim || (s === best.sim && entry.ev.ts > best.entry.ev.ts))) best = { sim: s, entry };
  }
  return best;
}

function safeRead(p) {
  try {
    const st = statSync(p);
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return null;
    const buf = readFileSync(p);
    if (buf.includes(0)) return null; // binary
    return buf.toString('utf8');
  } catch { return null; }
}

/** git notes written by `agentblame notes` become events, so provenance travels with the repo. */
export function notesToEvents(notes) {
  const out = [];
  for (const [commit, note] of notes) {
    for (const e of note?.entries || []) {
      out.push({
        source: e.source || 'notes', sessionId: e.sessionId, ts: e.ts, model: e.model, prompt: e.prompt,
        rel: e.file, file: e.file, tool: 'notes', fromNote: commit, verified: true,
        added: (e.lines || []).map((h, i) => ({ h, text: null, block: 0, pos: i })),
      });
    }
  }
  return out;
}

export function summarize(results) {
  const counts = { agent: 0, modified: 0, human: 0, unknown: 0, trivial: 0 };
  for (const r of results) counts[r.kind]++;
  const attributable = counts.agent + counts.modified + counts.human;
  return { ...counts, attributable, agentShare: attributable ? (counts.agent + counts.modified) / attributable : 0 };
}
