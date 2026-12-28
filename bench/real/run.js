#!/usr/bin/env node
// Real-session accuracy evaluation for agentblame. Run with:
//
//   node bench/real/run.js            all 10 tasks (each task is one real, paid `claude -p` run)
//   node bench/real/run.js --tasks N  the first N tasks
//   node bench/real/run.js --keep     keep the temporary repos and print their paths
//
// Per task: a throwaway git repo seeded from bench/real/fixtures/<id>, one real Claude
// Code session (haiku) that does the task, ground truth from the file diff on disk, a
// scripted human phase, then agentblame's attribution scored line by line.
//
// Claude Code writes each session transcript to ~/.claude/projects. This script reads
// those transcripts and does not delete them.
//
// Writes bench/real/results.json and docs/REAL-SESSIONS.md.

import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attributeFile, loadContext } from '../../src/attribute.js';
import { isTrivial } from '../../src/normalize.js';
import { TASKS } from './tasks.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const FIXTURES = join(HERE, 'fixtures');
const RESULTS_FILE = join(HERE, 'results.json');
const DOC_FILE = join(REPO, 'docs', 'REAL-SESSIONS.md');

const MODEL = 'haiku';
const ALLOWED_TOOLS = ['Edit', 'Write', 'MultiEdit', 'Read', 'Glob', 'Grep', 'Bash(node:*)', 'Bash(python3:*)', 'Bash(cat:*)', 'Bash(mkdir:*)'];
const MAX_TURNS = 25;
const AGENT_TIMEOUT_MS = 6 * 60 * 1000;
const RESAMPLES = 1000;
const CI_SEED = 20260601;
const SEED_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const LIGHT_FRACTION = 0.2;
const REWRITE_FRACTION = 0.05;
const AI_KINDS = new Set(['agent', 'modified']);
const METRICS = ['precision', 'recall', 'kindAccuracy', 'humanAsAI'];

const argv = process.argv.slice(2);
const KEEP = argv.includes('--keep');
const tasksFlag = argv.indexOf('--tasks');
const requested = tasksFlag === -1 ? TASKS.length : Number(argv[tasksFlag + 1]);
if (!Number.isInteger(requested) || requested < 1 || requested > TASKS.length) {
  console.error(`usage: node bench/real/run.js [--tasks N] [--keep]   (N from 1 to ${TASKS.length})`);
  process.exit(2);
}
const TASK_LIST = TASKS.slice(0, requested);

// ---------- small helpers ----------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const pickOne = (rng, arr) => arr[Math.floor(rng() * arr.length)];

function shuffle(rng, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const splitLines = (text) => {
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
};

const newAcc = () => ({ lines: 0, tp: 0, fp: 0, fn: 0, kindOk: 0, humanLines: 0, unknown: 0 });

function metricsOf(acc) {
  const r = (x) => (x == null || Number.isNaN(x) ? null : Number(x.toFixed(4)));
  return {
    precision: r(acc.tp + acc.fp ? acc.tp / (acc.tp + acc.fp) : null),
    recall: r(acc.tp + acc.fn ? acc.tp / (acc.tp + acc.fn) : null),
    kindAccuracy: r(acc.lines ? acc.kindOk / acc.lines : null),
    humanAsAI: r(acc.humanLines ? acc.fp / acc.humanLines : null),
    unknownShare: r(acc.lines ? acc.unknown / acc.lines : null),
    // Diagnostic only: kind accuracy over lines the tool did not label unknown.
    kindAccuracyAttributed: r(acc.lines - acc.unknown ? acc.kindOk / (acc.lines - acc.unknown) : null),
  };
}

const pool = (list) => list.reduce((into, from) => {
  for (const k of Object.keys(into)) into[k] += from[k];
  return into;
}, newAcc());

// ---------- git ----------

function git(cwd, args, env = {}) {
  return execFileSync('git', args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Commit everything in the work tree. `who` is both the commit message and the author name. */
function commitAll(root, who, isoDate) {
  git(root, ['add', '-A']);
  const dates = isoDate ? { GIT_AUTHOR_DATE: isoDate, GIT_COMMITTER_DATE: isoDate } : {};
  const ident = { GIT_AUTHOR_NAME: who, GIT_AUTHOR_EMAIL: 'bench@example.invalid', GIT_COMMITTER_NAME: who, GIT_COMMITTER_EMAIL: 'bench@example.invalid' };
  git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', who], { ...ident, ...dates });
}

// ---------- snapshots and ground truth ----------

/** Text files in the work tree, keyed by repo-relative path. Binary files and .git / .claude are skipped. */
function readTree(root) {
  const files = new Map();
  let skippedBinary = 0;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === '.claude') continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        const buf = readFileSync(abs);
        if (buf.includes(0)) {
          skippedBinary++;
          continue;
        }
        files.set(relative(root, abs).split(sep).join('/'), splitLines(buf.toString('utf8')));
      }
    }
  };
  walk(root);
  return { files, skippedBinary };
}

/** For each new line b[j], the index of the matching line in a (LCS), or -1. */
function lcsMatch(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const match = new Array(m).fill(-1);
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { match[j] = i; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return match;
}

/**
 * Ground truth after the agent session. Lines the agent added or changed are 'agent'
 * (a changed line is a removal plus an addition, so the new text is 'agent'). Lines
 * that survive the LCS keep the label they had before. New files are all 'agent'.
 */
function agentTruth(before, after) {
  const truth = new Map();
  for (const [rel, texts] of after) {
    const old = before.get(rel);
    if (!old) {
      truth.set(rel, texts.map((text) => ({ text, label: 'agent' })));
      continue;
    }
    const match = lcsMatch(old.map((l) => l.text), texts);
    truth.set(rel, texts.map((text, j) => ({ text, label: match[j] >= 0 ? old[match[j]].label : 'agent' })));
  }
  return truth;
}

// ---------- scripted human phase ----------

const KEYWORDS = new Set(['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'def', 'class', 'import', 'from', 'in', 'not', 'and', 'or', 'None', 'True', 'False', 'self', 'this', 'new', 'await', 'async', 'throw', 'null', 'undefined', 'true', 'false', 'print', 'range', 'len', 'require', 'export', 'module', 'exports', 'elif', 'with', 'as', 'try', 'except', 'finally', 'raise', 'yield', 'lambda', 'pass', 'break', 'continue', 'is', 'of', 'default', 'case', 'switch']);

/** Rename one identifier, or change one numeric literal, on a single line. Returns null if neither applies. */
function lightEdit(text, rng) {
  const idents = [...text.matchAll(/\b[A-Za-z_][A-Za-z0-9_]{2,}\b/g)].map((m) => m[0]).filter((w) => !KEYWORDS.has(w));
  const numbers = [...text.matchAll(/\b\d+\b/g)].map((m) => m[0]);
  let out = null;
  if (numbers.length && (!idents.length || rng() < 0.3)) {
    const n = pickOne(rng, numbers);
    out = text.replace(new RegExp(`\\b${n}\\b`), String(Number(n) + 1));
  } else if (idents.length) {
    const id = pickOne(rng, idents);
    out = text.replace(new RegExp(`\\b${id}\\b`), id + pickOne(rng, ['Value', 'Next', 'Local', 'Tmp', 'Old']));
  }
  return out && out !== text && !isTrivial(out) ? out : null;
}

/** Share of the new line's trigrams that also occur in the old line. */
function trigramShare(newText, oldText) {
  const grams = (s) => {
    const p = `  ${s.toLowerCase().replace(/\s+/g, '')} `;
    const out = new Set();
    for (let i = 0; i < p.length - 2; i++) out.add(p.slice(i, i + 3));
    return out;
  };
  const A = grams(newText), B = grams(oldText);
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return A.size ? inter / A.size : 1;
}

const NAMES = ['items', 'record', 'batch', 'entries', 'payload', 'session', 'queue', 'bucket', 'opts', 'row', 'usage', 'chunk', 'window', 'cursor'];
const FIELDS = ['total', 'status', 'owner', 'region', 'score', 'label', 'limit', 'hint', 'weight'];
const JS_TEMPLATES = [
  (a, b, p, n) => `const ${a} = ${b}.filter((x) => x.${p} != null);`,
  (a, b, p) => `if (!${a}.length) return ${b};`,
  (a, b, p) => `${b}.sort((x, y) => (x.${p} || 0) - (y.${p} || 0));`,
  (a, b, p) => `const ${a}Index = new Map(${b}.map((r) => [r.${p}, r]));`,
  (a, b, p, n) => `throw new Error('${b} is missing ${p} after ${n} tries');`,
  (a, b, p, n) => `return ${b}.slice(0, ${n} * 10);`,
  (a, b, p, n) => `${a}.${p} = ${a}.${p} ?? ${n} * 2;`,
  (a, b, p, n) => `console.debug('${a}', ${b}.length, '${p}');`,
];
const PY_TEMPLATES = [
  (a, b, p) => `${a} = [r for r in ${b} if r.get("${p}") is not None]`,
  (a, b) => `if not ${a}: return ${b}`,
  (a, b, p) => `${b}.sort(key=lambda r: r.get("${p}", 0))`,
  (a, b, p) => `${a}_index = {r["${p}"]: r for r in ${b}}`,
  (a, b, p, n) => `raise ValueError("${b} is missing ${p} after ${n} tries")`,
  (a, b, p, n) => `return ${b}[: ${n} * 10]`,
  (a, b, p, n) => `${a}["${p}"] = ${a}.get("${p}", ${n} * 2)`,
  (a, b, p) => `print("${a}", len(${b}), "${p}")`,
];

/** One human-style line of code in the file's language, without indentation. */
function humanCode(rng, py) {
  const b = pickOne(rng, NAMES);
  let a = pickOne(rng, NAMES) + pickOne(rng, ['', '_all', 'List', 'Copy']);
  if (a === b) a += '_all';
  const p = pickOne(rng, FIELDS);
  const n = 2 + Math.floor(rng() * 8);
  return pickOne(rng, py ? PY_TEMPLATES : JS_TEMPLATES)(a, b, p, n);
}

/** A fully rewritten version of oldText: new code, keeping the old indentation, sharing under half its trigrams. */
function rewriteLine(oldText, rng, py, used) {
  const lead = oldText.match(/^\s*/)[0];
  for (let attempt = 0; attempt < 40; attempt++) {
    const candidate = lead + humanCode(rng, py);
    if (isTrivial(candidate) || used.has(candidate.trim())) continue;
    if (trigramShare(candidate, oldText) < 0.5) return candidate;
  }
  return null;
}

/** Re-indent to 4 spaces per level and swap single-quoted strings to double quotes. */
function reformatLines(lines) {
  const leads = lines.map((l) => l.match(/^ */)[0].length).filter((n) => n > 0);
  const unit = leads.length ? Math.min(...leads) : 4;
  return lines.map((line) => {
    const lead = line.match(/^ */)[0];
    let out = lead.length ? '    '.repeat(Math.round(lead.length / unit)) + line.slice(lead.length) : line;
    out = out.replace(/'([^'"\\\n]*)'/g, '"$1"');
    return out;
  });
}

/**
 * Scripted human edits, deterministic per task. Labels move as described in
 * docs/REAL-SESSIONS.md; the file text on disk is rewritten to match.
 */
function humanPhase(root, truth, taskId) {
  const rng = mulberry32(hashString(taskId));
  const used = new Set([...truth.values()].flatMap((lines) => lines.map((l) => l.text.trim())));

  const candidates = [];
  for (const [rel, lines] of truth) {
    lines.forEach((l, i) => { if (l.label === 'agent' && !isTrivial(l.text)) candidates.push({ rel, i }); });
  }
  const order = shuffle(rng, candidates);
  const nLight = Math.round(LIGHT_FRACTION * candidates.length);
  const nRewrite = Math.round(REWRITE_FRACTION * candidates.length);
  const counts = { agentLines: candidates.length, lightEdited: 0, rewritten: 0, inserted: 0, reformatted: null };

  let idx = 0;
  while (counts.lightEdited < nLight && idx < order.length) {
    const line = truth.get(order[idx].rel)[order[idx].i];
    idx++;
    const edited = lightEdit(line.text, rng);
    if (!edited) continue;
    used.add(edited.trim());
    line.text = edited;
    line.label = 'modified';
    counts.lightEdited++;
  }
  while (counts.rewritten < nRewrite && idx < order.length) {
    const line = truth.get(order[idx].rel)[order[idx].i];
    idx++;
    const next = rewriteLine(line.text, rng, order[idx - 1].rel.endsWith('.py'), used);
    if (!next) continue;
    used.add(next.trim());
    line.text = next;
    line.label = 'human';
    counts.rewritten++;
  }

  // 3 to 6 new human lines as one block, in a randomly chosen file.
  const rels = [...truth.keys()].sort();
  const insertRel = pickOne(rng, rels);
  const insertLines = truth.get(insertRel);
  const k = 3 + Math.floor(rng() * 4);
  const at = Math.floor(rng() * (insertLines.length + 1));
  const lead = (insertLines[Math.max(0, at - 1)]?.text ?? '').match(/^\s*/)[0];
  const block = [];
  let guard = 0;
  while (block.length < k && guard++ < 500) {
    const text = lead + humanCode(rng, insertRel.endsWith('.py'));
    if (isTrivial(text) || used.has(text.trim())) continue;
    used.add(text.trim());
    block.push({ text, label: 'human' });
  }
  insertLines.splice(at, 0, ...block);
  counts.inserted = block.length;

  // One reformat pass: the file where it changes the most lines (labels unchanged).
  let best = null;
  for (const rel of rels) {
    const lines = truth.get(rel);
    const out = reformatLines(lines.map((l) => l.text));
    const changed = out.filter((t, i) => t !== lines[i].text).length;
    if (!best || changed > best.changed) best = { rel, changed, out };
  }
  if (best && best.changed > 0) {
    const lines = truth.get(best.rel);
    best.out.forEach((text, i) => { lines[i].text = text; });
    counts.reformatted = { file: best.rel, changed: best.changed };
  }

  for (const [rel, lines] of truth) {
    writeFileSync(join(root, rel), lines.map((l) => l.text).join('\n') + (lines.length ? '\n' : ''));
  }
  return counts;
}

// ---------- scoring ----------

/** Attribute every file with the public API and score non-trivial lines, as bench/run.js does. */
function scoreTask(root, truth) {
  const ctx = loadContext(root, { codex: false, opencode: false, notes: false, cache: false });
  const acc = newAcc();
  const truthCounts = { agent: 0, modified: 0, human: 0 };
  for (const [rel, lines] of truth) {
    const res = attributeFile(ctx, rel);
    if (!res || res.length !== lines.length) throw new Error(`line count mismatch in ${rel}`);
    lines.forEach((line, i) => {
      if (isTrivial(line.text)) return;
      const pred = res[i].kind;
      const tPos = AI_KINDS.has(line.label);
      const pPos = AI_KINDS.has(pred);
      acc.lines++;
      if (tPos && pPos) acc.tp++;
      else if (!tPos && pPos) acc.fp++;
      else if (tPos && !pPos) acc.fn++;
      if (pred === line.label) acc.kindOk++;
      if (line.label === 'human') acc.humanLines++;
      if (pred === 'unknown') acc.unknown++;
      truthCounts[line.label]++;
    });
  }
  return { acc, truthCounts, events: ctx.events.length };
}

// ---------- the agent session ----------

/** Run `claude -p` for one task in `root`. Throws with the exact CLI error if it fails to produce a result. */
function runAgent(task, root) {
  const prompt = `${task.prompt}. Work only inside this directory. Do not run git commands.`;
  const started = Date.now();
  const r = spawnSync('claude', [
    '-p', prompt,
    '--model', MODEL,
    '--permission-mode', 'acceptEdits',
    '--allowedTools', ...ALLOWED_TOOLS,
    '--max-turns', String(MAX_TURNS),
    '--output-format', 'json',
  ], {
    cwd: root,
    encoding: 'utf8',
    timeout: AGENT_TIMEOUT_MS,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  const wallSeconds = Number(((Date.now() - started) / 1000).toFixed(1));
  const timedOut = r.error?.code === 'ETIMEDOUT';
  if (r.error && !timedOut) throw new Error(`claude failed to start: ${r.error.message}`);
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* handled below */ }
  if (!json && !timedOut) {
    const detail = (r.stderr || r.stdout || '').trim().slice(0, 800) || `exit status ${r.status}`;
    throw new Error(`claude produced no JSON result (status ${r.status}): ${detail}`);
  }
  return { json, timedOut, wallSeconds, status: r.status };
}

/** Tool names used in the session's transcript (top level and subagents), read from ~/.claude/projects. */
function toolsUsed(sessionId, root) {
  const tools = {};
  if (!sessionId) return { found: false, tools };
  // Same two spellings of the root that the attribution code accepts (macOS /private prefix or not).
  const names = [root, root.replace(/^\/private(?=\/)/, '')].map((p) => p.replace(/[^A-Za-z0-9]/g, '-'));
  const files = [];
  for (const name of new Set(names)) {
    const dir = join(homedir(), '.claude', 'projects', name);
    files.push(join(dir, `${sessionId}.jsonl`));
    const sub = join(dir, sessionId, 'subagents');
    if (existsSync(sub)) for (const f of readdirSync(sub)) if (f.endsWith('.jsonl')) files.push(join(sub, f));
  }
  let found = false;
  for (const file of files) {
    if (!existsSync(file)) continue;
    found = true;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.includes('"tool_use"')) continue;
      let d;
      try { d = JSON.parse(line); } catch { continue; }
      if (d.type !== 'assistant' || !Array.isArray(d.message?.content)) continue;
      for (const b of d.message.content) {
        if (b?.type === 'tool_use') tools[b.name] = (tools[b.name] || 0) + 1;
      }
    }
  }
  return { found, tools };
}

// ---------- one task ----------

function validateSeed(task, seedFiles) {
  if (seedFiles.size < 2 || seedFiles.size > 4) throw new Error(`${task.id}: seed has ${seedFiles.size} files, need 2 to 4`);
  for (const [rel, lines] of seedFiles) {
    if (lines.length < 30 || lines.length > 120) throw new Error(`${task.id}: ${rel} has ${lines.length} lines, need 30 to 120`);
  }
}

function runTask(task) {
  const started = Date.now();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ab-real-')));
  const row = { id: task.id, title: task.title, language: task.language, kind: task.kind };
  try {
    cpSync(join(FIXTURES, task.id), root, { recursive: true });
    const seed = readTree(root).files;
    validateSeed(task, seed);

    git(root, ['init', '-q']);
    commitAll(root, 'human', new Date(Date.now() - SEED_AGE_MS).toISOString());
    const before = new Map([...seed].map(([rel, lines]) => [rel, lines.map((text) => ({ text, label: 'human' }))]));

    const agent = runAgent(task, root);
    const after = readTree(root);
    const truth = agentTruth(before, after.files);
    commitAll(root, 'agent session', null);

    const human = humanPhase(root, truth, task.id);
    commitAll(root, 'human edits', null);

    const scored = scoreTask(root, truth);
    const transcript = toolsUsed(agent.json?.session_id, root);
    const j = agent.json || {};
    Object.assign(row, {
      files: truth.size,
      newFiles: [...truth.keys()].filter((rel) => !before.has(rel)).length,
      lines: scored.acc.lines,
      metrics: metricsOf(scored.acc),
      truth: scored.truthCounts,
      human,
      raw: scored.acc,
      cost: j.total_cost_usd ?? null,
      seconds: j.duration_ms != null ? Number((j.duration_ms / 1000).toFixed(1)) : agent.wallSeconds,
      wallSeconds: agent.wallSeconds,
      tools: transcript.tools,
      transcriptFound: transcript.found,
      claudeEvents: scored.events,
      sessionId: j.session_id ?? null,
      subtype: j.subtype ?? null,
      isError: j.is_error ?? null,
      turns: j.num_turns ?? null,
      permissionDenials: Array.isArray(j.permission_denials) ? j.permission_denials.length : null,
      timedOut: agent.timedOut,
      skippedBinary: after.skippedBinary,
    });
    if (!scored.events) throw new Error('no transcript events were loaded for this repo');
    row.wallMs = Date.now() - started;
  } catch (err) {
    row.error = err.message;
  } finally {
    if (KEEP) console.log(`  kept ${root}`);
    else rmSync(root, { recursive: true, force: true });
  }
  return row;
}

// ---------- aggregation ----------

function percentile(sorted, p) {
  return sorted[Math.round(p * (sorted.length - 1))];
}

function aggregate(rows) {
  const ok = rows.filter((r) => !r.error);
  const overall = metricsOf(pool(ok.map((r) => r.raw)));
  overall.lines = ok.reduce((s, r) => s + r.raw.lines, 0);
  overall.tasks = ok.length;

  const rng = mulberry32(CI_SEED);
  const draws = Object.fromEntries(METRICS.map((m) => [m, []]));
  for (let b = 0; b < RESAMPLES && ok.length > 1; b++) {
    const sample = [];
    for (let j = 0; j < ok.length; j++) sample.push(ok[Math.floor(rng() * ok.length)].raw);
    const m = metricsOf(pool(sample));
    for (const k of METRICS) if (m[k] != null) draws[k].push(m[k]);
  }
  const ci = {};
  for (const k of METRICS) {
    const s = [...draws[k]].sort((a, b) => a - b);
    ci[k] = s.length ? [percentile(s, 0.025), percentile(s, 0.975)] : null;
  }
  const sum = (f) => ok.reduce((s, r) => s + (f(r) ?? 0), 0);
  const totals = {
    costUsd: Number(sum((r) => r.cost).toFixed(4)),
    agentSeconds: Number(sum((r) => r.seconds).toFixed(1)),
  };
  return { overall, ci, totals, tasksOk: ok.length, tasksFailed: rows.length - ok.length };
}

// ---------- outputs ----------

const pct = (x, d = 1) => (x == null ? 'n/a' : `${(100 * x).toFixed(d)}%`);
const withCi = (v, ci) => (v == null ? 'n/a' : ci ? `${pct(v)} (${pct(ci[0])}–${pct(ci[1])})` : pct(v));
const toolCell = (t) => Object.entries(t || {}).map(([k, v]) => `${k} ${v}`).join(', ') || '-';

function writeDoc(results) {
  const { rows, summary, meta } = results;
  const partial = meta.tasksRequested < meta.tasksAvailable;
  const table = rows.map((r) => {
    if (r.error) return `| ${r.id} | ${r.kind} | ${r.language} | – | – | – | – | – | – | – | error: ${r.error.replace(/\|/g, '/').slice(0, 120)} |`;
    const m = r.metrics;
    return `| ${r.id} | ${r.kind} | ${r.language} | ${r.files} (${r.newFiles} new) | ${r.lines} | ${pct(m.precision)} | ${pct(m.recall)} | ${pct(m.kindAccuracy)} | ${pct(m.humanAsAI)} | ${pct(m.unknownShare)} | $${(r.cost ?? 0).toFixed(4)} / ${r.seconds}s |`;
  }).join('\n');
  const o = summary.overall;
  const ci = summary.ci;
  const doc = `# Real-session accuracy evaluation

${partial ? `> **Partial run.** This page was generated from ${meta.tasksRequested} of ${meta.tasksAvailable} tasks (\`--tasks ${meta.tasksRequested}\`). The confidence intervals need the full set of 10 tasks.\n\n` : ''}This evaluation checks agentblame against sessions produced by the real Claude Code CLI,
not against synthetic transcripts. The synthetic benchmark (\`docs/BENCHMARK.md\`) writes its transcripts
itself, so it cannot show how the tool behaves on what Claude Code actually writes. Here, ground truth comes from
the files on disk. The transcripts come from a real \`claude -p\` run.

Generated ${meta.generated} by \`node bench/real/run.js\`. Results: \`bench/real/results.json\`.
Claude Code version ${meta.claudeVersion}, model \`${MODEL}\`, ${meta.tasksOk ?? summary.tasksOk} tasks scored${summary.tasksFailed ? `, ${summary.tasksFailed} failed` : ''}.

## Method

1. **Seed.** Each task copies its human-written fixture files (2 to 4 files, 30 to 120 lines) into a new
   temporary git repository. The commit is authored as \`human\` and dated 3 days before the run.
2. **Ground truth before the agent.** Every seed line is labelled \`human\`.
3. **Real agent session.** \`claude -p\` runs in that repository with \`--model ${MODEL}\`,
   \`--permission-mode acceptEdits\`, a tool allowlist (\`${ALLOWED_TOOLS.join(' ')}\`),
   \`--max-turns ${MAX_TURNS}\` and a ${AGENT_TIMEOUT_MS / 60000}-minute timeout. The prompt says to
   work only in that directory and not to run git. The cost and duration come from the JSON result.
4. **Ground truth after the agent.** Each file is diffed line by line against its snapshot (LCS). Added or
   changed lines are \`agent\`. Lines that survive keep their label. New files are all \`agent\`. The
   result is committed as \`agent session\`.
5. **Scripted human phase.** A deterministic PRNG seeded from the task id makes these edits:
   - 20% of the agent's non-trivial lines get one renamed identifier or one changed number → \`modified\`.
   - 5% of them are fully rewritten (under half of the new line's trigrams come from the old line) → \`human\`.
   - 3 to 6 new human lines are inserted as one block in one file → \`human\`.
   - One file gets a reformat pass: re-indented to 4 spaces per level and single quotes swapped to double. Labels are unchanged.

   The result is committed as \`human edits\`, dated now.
6. **Attribution.** \`loadContext(root, { codex: false, opencode: false, notes: false, cache: false })\` reads the default
   \`~/.claude/projects\` directory. Then \`attributeFile\` runs on every file.
7. **Scoring.** Lines where \`isTrivial\` (from \`src/normalize.js\`) is true are excluded. Precision, recall,
   kind accuracy and human-as-AI use the same definitions as \`bench/run.js\`.
8. **Aggregation.** Totals pool the line counts of all tasks. The 95% intervals are percentile intervals from
   ${RESAMPLES} bootstrap resamples over tasks (with replacement), PRNG seed ${CI_SEED}.

## Results

| Task | Kind | Lang | Files | Scored lines | Precision | Recall | Kind acc. | Human as AI | Unknown | Cost / time |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
${table}

**Overall** (${o.tasks} tasks, ${o.lines} scored lines):

| Metric | Value (95% CI over tasks) |
|---|---|
| Precision | ${withCi(o.precision, ci.precision)} |
| Recall | ${withCi(o.recall, ci.recall)} |
| Kind accuracy | ${withCi(o.kindAccuracy, ci.kindAccuracy)} |
| Human as AI | ${withCi(o.humanAsAI, ci.humanAsAI)} |
| Unknown (share of scored lines) | ${pct(o.unknownShare)} |
| Kind accuracy over attributed lines only (diagnostic) | ${pct(o.kindAccuracyAttributed)} |

Total agent cost **$${summary.totals.costUsd.toFixed(4)}**, total agent time ${summary.totals.agentSeconds} s
(from Claude Code's own JSON result).

### Tools the agent used

${rows.filter((r) => !r.error).map((r) => `- \`${r.id}\`: ${toolCell(r.tools)}`).join('\n') || '- (no completed tasks)'}

## Reading the numbers

- **Unknown lines count as wrong in kind accuracy.** Seed lines are dated 3 days before the first transcript, so
  attribution labels untouched seed lines \`unknown\` (it has no transcript covering them). This is the tool's
  intended answer for code that predates the transcripts, and the ground truth says \`human\`. The diagnostic
  row shows accuracy with those lines removed. Precision, recall and human-as-AI are not affected, since
  \`unknown\` is never counted as AI.
- **Synthetic runs add an anchor.** \`bench/run.js\` adds an unrelated session 5 days earlier so that human
  code is covered. This evaluation adds none, because every transcript is real and the run costs money.

## Costs and what was kept

- Each task is one real \`claude -p\` session. The total cost is in the table and in \`results.json\`.
- **Transcripts stay in your Claude Code history.** Claude Code wrote each session to
  \`~/.claude/projects/<encoded temp path>/<session>.jsonl\`. This script reads those files but does not delete them,
  so they remain in the user's Claude Code history under \`~/.claude\`. The temporary repositories are
  deleted unless \`--keep\` is given.

## Caveats

- **One model.** Every session uses \`${MODEL}\`. Results for other models are not implied.
- **Tasks are ours.** We wrote the ten tasks and their seed code. They are small (30 to 120 line files), and
  they do not represent a production codebase.
- **Scripted human edits.** Light edits rename one identifier or change one number. Full rewrites and the
  inserted block come from templates. Real human edits are usually larger and mixed with agent code.
- **n = ${summary.tasksOk} tasks.** Intervals over tasks are wide, and a single task moves the totals a lot.
- **Global Claude Code settings apply.** The sessions use the user's \`~/.claude\` configuration (global
  CLAUDE.md, hooks). The temporary repositories sit outside the home directory, so no project CLAUDE.md applies.
- **Writes the parser cannot see.** The tool reads Edit, Write, MultiEdit, Bash \`cat\` heredocs and \`sed -i\`.
  Files that a \`node\` or \`python3\` script writes are not visible to it, so their lines would show as \`unknown\`
  or \`human\` in the attribution while the truth says \`agent\`. Tool counts come from the top-level transcript
  and from \`subagents/\` where present.

## Reproduce

\`\`\`sh
node bench/real/run.js            # all 10 tasks, real usage
node bench/real/run.js --tasks 1  # smoke test
node bench/real/run.js --keep     # keep the temporary repositories
\`\`\`
`;
  writeFileSync(DOC_FILE, doc);
}

function main() {
  if (process.env.AGENTBLAME_CLAUDE_DIR) {
    console.error(`warning: AGENTBLAME_CLAUDE_DIR is set (${process.env.AGENTBLAME_CLAUDE_DIR}); attribution will read that directory instead of ~/.claude/projects`);
  }
  const t0 = Date.now();
  let claudeVersion = 'unknown';
  try { claudeVersion = execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim(); } catch { /* reported in results */ }

  const rows = [];
  for (const task of TASK_LIST) {
    process.stdout.write(`[${rows.length + 1}/${TASK_LIST.length}] ${task.id} ... `);
    const row = runTask(task);
    rows.push(row);
    if (row.error) {
      console.log(`ERROR: ${row.error}`);
    } else {
      const m = row.metrics;
      console.log(`lines ${row.lines}, precision ${pct(m.precision)}, recall ${pct(m.recall)}, kind ${pct(m.kindAccuracy)}, humanAsAI ${pct(m.humanAsAI)}, events ${row.claudeEvents}, cost $${(row.cost ?? 0).toFixed(4)}, ${row.seconds}s`);
    }
  }

  const summary = aggregate(rows);
  const results = {
    generated: new Date().toISOString(),
    meta: {
      claudeVersion,
      model: MODEL,
      allowedTools: ALLOWED_TOOLS,
      maxTurns: MAX_TURNS,
      agentTimeoutSeconds: AGENT_TIMEOUT_MS / 1000,
      tasksRequested: TASK_LIST.length,
      tasksAvailable: TASKS.length,
      tasksOk: summary.tasksOk,
      ci: { level: 0.95, method: 'percentile bootstrap over tasks (with replacement)', resamples: RESAMPLES, prngSeed: CI_SEED },
      runtimeSeconds: Number(((Date.now() - t0) / 1000).toFixed(1)),
    },
    rows: rows.map(({ raw, ...rest }) => rest),
    summary: { ...summary, tasksOk: summary.tasksOk, tasksFailed: summary.tasksFailed },
  };
  writeFileSync(RESULTS_FILE, JSON.stringify(results, null, 2) + '\n');
  writeDoc({ rows, summary: { ...summary, overall: { ...summary.overall, precision: summary.overall.precision } }, meta: { ...results.meta, generated: results.generated, claudeVersion, tasksRequested: TASK_LIST.length, tasksAvailable: TASKS.length } });

  const o = summary.overall;
  console.log(`\nOverall (${summary.tasksOk} ok, ${summary.tasksFailed} failed): precision ${pct(o.precision)}, recall ${pct(o.recall)}, kind ${pct(o.kindAccuracy)}, humanAsAI ${pct(o.humanAsAI)}, unknown ${pct(o.unknownShare)}`);
  console.log(`Cost $${summary.totals.costUsd.toFixed(4)}, agent time ${summary.totals.agentSeconds}s, runtime ${results.meta.runtimeSeconds}s`);
  console.log(`Wrote ${RESULTS_FILE} and ${DOC_FILE}`);
}

main();
