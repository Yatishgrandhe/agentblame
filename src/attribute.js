import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadClaudeEvents } from './sources/claude.js';
import { loadCodexEvents } from './sources/codex.js';
import { loadOpencodeEvents, opencodeDb } from './sources/opencode.js';
import { blame, readNotes, worktrees } from './git.js';
import { canonical, compact, hash, isTrivial, normalizeLine, splitLines, trigrams } from './normalize.js';
import { progressReporter } from './progress.js';

const SLACK_MS = 5 * 60 * 1000; // clock skew between transcript timestamps and git
// Hand-picked before the benchmark existed; not tuned. A token-level alternative was
// tried and rejected on held-out seeds (see docs/BENCHMARK.md, S5).
const FUZZY_THRESHOLD = 0.72;
// A formatter rarely wraps a statement over more lines than this; it bounds the reflow search.
const REFLOW_MAX_LINES = 60;
const REFLOW_MIN_LEN = 12;
const START_KEY_LEN = 8;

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
  // pathIndex is filled lazily, per repository path, by pathIndex() below.
  return { root, events, byHash, byPath, coverageStart, fuzzyIndex: new Map(), pathIndex: new Map() };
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
  // A rebase keeps the author date of a line written before the agent edit, and gives it a new
  // committer date. So a line can only be a moved or fuzzy copy of an edit made before its author date.
  const authorTime = (b) => (!b || b.uncommitted ? now : b.authorTime || 0);
  const validAuthor = (entry, b) => entry.ev.ts <= authorTime(b) + SLACK_MS;

  const trivial = lines.map((line) => isTrivial(line));
  const originOf = (i) => bl?.[i]?.origPath || null;
  const aliases = renameAliases(ctx, rel, lines, trivial, originOf);
  // The paths a line's agent edits may come from: this file, its rename aliases, and the path
  // git says the line had when it was first written.
  const pools = lines.map((_, i) => [...new Set([rel, ...aliases, ...(originOf(i) ? [originOf(i)] : [])])]);

  // Pass 1: exact / normalized hash matches, then moved blocks.
  const cands = lines.map((line, i) => {
    if (trivial[i]) return null;
    const list = ctx.byHash.get(hash(normalizeLine(line))) || [];
    return list.filter((e) => valid(e, bl?.[i]));
  });
  const pick = new Array(lines.length).fill(null);
  for (let i = 0; i < lines.length; i++) {
    if (cands[i] === null) continue;
    const pool = pools[i];
    let p = latest(cands[i].filter((e) => pool.includes(e.ev.rel)));
    let match = p ? (p.text === lines[i] ? 'exact' : 'normalized') : null;

    // Cross-file matches only count as part of a moved *block* (≥3 consecutive
    // lines from the same agent edit) — a lone `return null` elsewhere is noise.
    if (!p && cands[i].length) {
      p = latest(cands[i].filter((e) => !pool.includes(e.ev.rel) && blockSupport(cands, i, e) >= 3 && validAuthor(e, bl?.[i])));
      if (p) match = 'moved';
    }
    if (p) pick[i] = { match, confidence: match === 'exact' || match === 'normalized' ? 'high' : 'medium', event: p.ev };
  }

  // Pass 1b: a formatter wrapped or joined a statement, so the text is the agent's, in other lines.
  reflowSplits(ctx, lines, trivial, pools, bl, pick, commitTime);
  reflowJoins(ctx, lines, trivial, pools, bl, pick, valid);

  const out = lines.map((line, i) => {
    const b = bl?.[i] || null;
    const base = { line: i + 1, text: line, blame: b };
    if (trivial[i]) return { ...base, kind: 'trivial' };
    if (pick[i]) return { ...base, kind: 'agent', ...pick[i] };

    // Pass 2: fuzzy — agent-written line a human later edited.
    const fz = fuzzyMatch(ctx, pools[i], line, b, validAuthor);
    if (fz) return { ...base, kind: 'modified', match: 'fuzzy', confidence: fz.sim > 0.85 ? 'medium' : 'low', similarity: Number(fz.sim.toFixed(2)), original: fz.entry.text, event: fz.entry.ev };

    const t = commitTime(b);
    if (t < ctx.coverageStart - SLACK_MS) return { ...base, kind: 'unknown' };
    return { ...base, kind: 'human' };
  });
  return out;
}

/**
 * Per-path lookup tables for the reflow passes, built once per context and path.
 *   canon:  canonical text of each agent line of the path -> its entries (a split matches here)
 *   starts: first START_KEY_LEN characters of each agent line that can open a run of several
 *           lines (a join looks here, so it does not scan every run)
 *   maxLen: longest canonical agent line, which bounds how far a split may grow
 */
function pathIndex(ctx, path) {
  let idx = ctx.pathIndex.get(path);
  if (idx) return idx;
  idx = { canon: new Map(), starts: new Map(), maxLen: 0 };
  const entries = ctx.byPath.get(path) || [];
  const seen = new Set();
  for (const entry of entries) {
    const c = canonical(compact(entry.text));
    if (!idx.canon.has(c)) idx.canon.set(c, []);
    idx.canon.get(c).push(entry);
    if (c.length > idx.maxLen) idx.maxLen = c.length;
    if (!seen.has(entry.ev)) {
      seen.add(entry.ev);
      indexStarts(idx, entry.ev);
    }
  }
  ctx.pathIndex.set(path, idx);
  return idx;
}

function indexStarts(idx, ev) {
  for (let k = 0; k < ev.added.length; k++) {
    const text = ev.added[k].text;
    if (text == null) continue;
    // A trailing comma is dropped too: when the next line is a closing bracket, the formatter's
    // comma goes away, so the joined text starts with the same characters minus this comma.
    const key = canonical(compact(text)).replace(/,$/, '').slice(0, START_KEY_LEN);
    if (!key) continue;
    if (!idx.starts.has(key)) idx.starts.set(key, []);
    idx.starts.get(key).push({ ev, k });
  }
}

function poolMaxLen(ctx, paths) {
  let m = 0;
  for (const p of paths) m = Math.max(m, pathIndex(ctx, p).maxLen);
  return m;
}

/**
 * Split: several lines of the file are one agent line. A run of lines i..j joins to the
 * agent line's canonical text. Each non-trivial unpicked line of the run gets the event.
 */
function reflowSplits(ctx, lines, trivial, pools, bl, pick, commitTime) {
  for (let i = 0; i < lines.length; i++) {
    if (pick[i]) continue;
    const pool = pools[i];
    const maxLen = poolMaxLen(ctx, pool);
    if (maxLen < REFLOW_MIN_LEN) continue;
    let joined = compact(lines[i]);
    let minTime = trivial[i] ? Infinity : commitTime(bl?.[i]);
    for (let j = i + 1; j < lines.length && j <= i + REFLOW_MAX_LINES; j++) {
      joined += compact(lines[j]);
      if (!trivial[j]) minTime = Math.min(minTime, commitTime(bl?.[j]));
      const canon = canonical(joined);
      if (canon.length > maxLen) break;
      if (canon.length < REFLOW_MIN_LEN || minTime === Infinity) continue;
      let best = null;
      for (const p of pool) {
        for (const e of pathIndex(ctx, p).canon.get(canon) || []) {
          if (e.ev.ts <= minTime + SLACK_MS && (!best || e.ev.ts > best.ev.ts)) best = e;
        }
      }
      if (!best) continue;
      let credited = 0;
      for (let k = i; k <= j; k++) {
        if (trivial[k] || pick[k]) continue;
        pick[k] = { match: 'reflowed', confidence: 'medium', event: best.ev, original: best.text };
        credited++;
      }
      if (credited) break;
    }
  }
}

/**
 * Join: one line of the file is several agent lines, which were written as one statement and
 * split by the agent's edit. Consecutive added lines of one hunk are compared, so a changed
 * argument cannot match.
 */
function reflowJoins(ctx, lines, trivial, pools, bl, pick, valid) {
  for (let i = 0; i < lines.length; i++) {
    if (pick[i] || trivial[i]) continue;
    const best = joinMatch(ctx, pools[i], lines[i], bl?.[i] || null, valid);
    if (best) pick[i] = { match: 'reflowed', confidence: 'medium', event: best.ev, original: best.original };
  }
}

function joinMatch(ctx, paths, line, b, valid) {
  const target = canonical(compact(line));
  if (target.length < REFLOW_MIN_LEN) return null;
  let best = null;
  for (const p of paths) {
    const idx = pathIndex(ctx, p);
    // A start line's key is its own first characters, so try every prefix length of the target.
    for (let len = Math.min(START_KEY_LEN, target.length); len >= 1; len--) {
      for (const { ev, k } of idx.starts.get(target.slice(0, len)) || []) {
        if (!valid({ ev }, b) || (best && best.ev.ts >= ev.ts)) continue;
        const original = joinRun(ev.added, k, target);
        if (original !== null) best = { ev, original };
      }
    }
  }
  return best;
}

/** The added lines from k on, joined, if they are a run of two or more that equals `target`. */
function joinRun(added, k, target) {
  let acc = '';
  for (let t = k; t < added.length && t < k + REFLOW_MAX_LINES; t++) {
    const a = added[t];
    if (a.text == null) break;
    if (t > k && (a.block !== added[t - 1].block || a.pos !== added[t - 1].pos + 1)) break;
    acc += compact(a.text);
    const c = canonical(acc);
    // Canonical text only grows as lines are added, so a longer run cannot come back to target.
    if (c.length > target.length) break;
    if (t > k && c === target) return added.slice(k, t + 1).map((x) => x.text).join('\n');
  }
  return null;
}

/**
 * Paths this file was renamed from (git mv). A rename alias is an origin path that most of the
 * file's non-trivial lines come from (at least half) and that is gone from the working tree.
 * Agent edits to the old path then count as edits to this file.
 */
function renameAliases(ctx, rel, lines, trivial, originOf) {
  const from = new Map();
  let nonTrivial = 0;
  for (let i = 0; i < lines.length; i++) {
    if (trivial[i]) continue;
    nonTrivial++;
    const o = originOf(i);
    if (o && o !== rel) from.set(o, (from.get(o) || 0) + 1);
  }
  const out = [];
  for (const [p, count] of from) {
    if (count * 2 >= nonTrivial && !existsSync(join(ctx.root, p))) out.push(p);
  }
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

/**
 * The agent line most similar to `line` among the agent lines of `paths` (at or above
 * FUZZY_THRESHOLD). Same answer as scanning every entry with similarity(): higher similarity
 * wins, then the later event, then the first one in scan order (paths, then pool order).
 */
export function fuzzyMatch(ctx, paths, line, b, valid) {
  const query = normalizeLine(line);
  if (query.length < 12) return null;
  const A = trigrams(query);
  let best = null;
  let bestOrd = null;
  for (let pi = 0; pi < paths.length; pi++) {
    const idx = fuzzyPathIndex(ctx, paths[pi]);
    // Trigrams of the query that occur in this path, rarest first. Trigrams that occur nowhere
    // in the path come first: they can never be shared, and the prefix bound does not care about order.
    const present = [];
    let absent = 0;
    for (const g of A) {
      const id = idx.vocab.get(g);
      if (id === undefined) absent++;
      else present.push(id);
    }
    present.sort((x, y) => idx.df(x) - idx.df(y));
    const inQuery = new Set(present);
    const size = A.size;
    // Dice >= t implies Jaccard J >= t/(2-t), and J <= overlap/|A|, so the overlap is at least
    // floor(t|A|/(2-t)). Keep one less than that, so float rounding cannot cut a match. Any entry
    // that reaches the bound shares a trigram with the first |A| - need + 1 trigrams of A.
    const need = Math.floor(FUZZY_THRESHOLD * size / (2 - FUZZY_THRESHOLD)) - 1;
    const prefix = need <= 0 ? size : size - need + 1;
    const usable = Math.min(present.length, Math.max(0, prefix - absent));
    const cands = new Set();
    for (let k = 0; k < usable; k++) {
      const id = present[k];
      for (let t = idx.start[id]; t < idx.start[id + 1]; t++) cands.add(idx.postings[t]);
    }
    for (const e of cands) {
      const entry = idx.entries[e];
      if (!valid(entry, b) || entry.text == null) continue;
      const ids = idx.ids[e];
      if (ids.length === 0) continue;
      let inter = 0;
      for (const id of ids) if (inQuery.has(id)) inter++;
      const s = (2 * inter) / (size + ids.length);
      if (s < FUZZY_THRESHOLD) continue;
      const ord = pi * 1e9 + e;
      if (!best || s > best.sim || (s === best.sim && (entry.ev.ts > best.entry.ev.ts || (entry.ev.ts === best.entry.ev.ts && ord < bestOrd)))) {
        best = { sim: s, entry };
        bestOrd = ord;
      }
    }
  }
  return best;
}

/**
 * Per-path trigram index for fuzzyMatch, built once per context and path. Trigrams are interned
 * to small integers; each agent line keeps its trigram ids, and postings (CSR, typed arrays)
 * map a trigram id to the pool positions that contain it. Typed arrays keep a large history
 * to a few bytes per trigram instead of a JS Set of strings per line.
 */
function fuzzyPathIndex(ctx, path) {
  let idx = ctx.fuzzyIndex.get(path);
  if (idx) return idx;
  const entries = ctx.byPath.get(path) || [];
  const vocab = new Map();
  const ids = entries.map((e) => {
    if (e.text == null) return EMPTY_IDS;
    const grams = trigrams(normalizeLine(e.text));
    const out = new Uint32Array(grams.size);
    let k = 0;
    for (const g of grams) {
      let id = vocab.get(g);
      if (id === undefined) { id = vocab.size; vocab.set(g, id); }
      out[k++] = id;
    }
    return out;
  });
  const df = new Uint32Array(vocab.size);
  for (const a of ids) for (const id of a) df[id]++;
  const start = new Uint32Array(vocab.size + 1);
  for (let i = 0; i < vocab.size; i++) start[i + 1] = start[i] + df[i];
  const postings = new Uint32Array(start[vocab.size]);
  const fill = start.slice(0, vocab.size);
  for (let e = 0; e < ids.length; e++) for (const id of ids[e]) postings[fill[id]++] = e;
  idx = { entries, ids, vocab, start, postings, df: (id) => start[id + 1] - start[id] };
  ctx.fuzzyIndex.set(path, idx);
  return idx;
}

const EMPTY_IDS = new Uint32Array(0);

export function safeRead(p) {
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
