#!/usr/bin/env node
// Generates the landing page data in site/src/data from the real repo and the
// local Claude Code transcripts. Run with: npm run gen-data (from site/).
//
// Privacy: a prompt is shown only when it came from a subagent transcript (an
// orchestrator's task brief). Every other prompt is replaced by a fixed
// placeholder. Shown prompts go through redact(), are truncated, and have
// absolute paths and the local username removed.

// format.js reads NO_COLOR at import time, so this must run before any import of the library.
process.env.NO_COLOR = '1';

import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { userInfo } from 'node:os';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = realpathSync(resolve(SITE, '..'));
const DATA = join(SITE, 'src', 'data');
const lib = (p) => import(pathToFileURL(join(ROOT, p)).href);

const { loadContext, attributeFile, summarize } = await lib('src/attribute.js');
const { redact, truncate } = await lib('src/redact.js');
const { git } = await lib('src/git.js');
const { bold, dim, magenta, pad, pct, shortModel, who, date } = await lib('src/format.js');
const { renderMarkdown } = await lib('src/commands/pr.js');

const HIDDEN = '(maintainer prompt, hidden)';
const PROMPT_MAX = 220;
const KIND = { agent: 'a', modified: 'm', human: 'h', unknown: 'u' };
const WIN_FILE = 'src/attribute.js';
const WIN_LEN = 21;

// Repository scope shown on the site.
const SCOPE = ['src/', 'bin/', 'bench/', 'test/', 'crates/codecity/src/', 'site/src/'];
// Generated or non-source files that would distort the city: benchmark output, the generated site
// data itself, the benchmark write-up, and wasm/build output.
const OUT_OF_SCOPE = [
  /^site\/src\/wasm\//,
  /^site\/src\/data\//,
  /^bench\/results\.json$/,
  /^bench\/.*\.json$/,
  /^docs\/BENCHMARK\.md$/,
];
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|composer\.lock|go\.sum)$/;
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|wasm|pdf|zip|gz|tgz|tar|7z|mp3|mp4|mov|webm|wav|ogg|bin|dat|so|dylib|o|a|rlib)$/i;

const USER = userInfo().username;
const USER_RE = USER ? new RegExp(USER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;

/** Remove absolute paths and the local username from any text that leaves this script. */
function scrub(s) {
  let out = String(s ?? '');
  out = out.split(`${ROOT}/`).join('');
  out = out.replace(/\/(Users|home)\/[^/\s]+\/opensource\/agentblame\//g, '');
  out = out.replace(/\/(Users|home)\/[^/\s]+\/opensource\/agentblame(?![\w.-])/g, '.');
  out = out.replace(/\/(Users|home)\/[^/\s]+/g, '/$1/[user]');
  if (USER_RE) out = out.replace(USER_RE, '[user]');
  return out;
}

function clip(s, n) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** The prompt text for an event, after the privacy rule. Null only when a shown prompt is empty. */
function promptOf(ev) {
  if (ev.subagent !== true) return HIDDEN;
  return truncate(scrub(redact(ev.prompt || '')), PROMPT_MAX) || null;
}

/** Same as promptOf, but for a table cell of width n (the CLI's own truncation). */
function promptCell(ev, n, empty = '') {
  if (ev.subagent !== true) return HIDDEN;
  return truncate(scrub(redact(ev.prompt || empty)), n);
}

function assertClean(name, text) {
  if (/\/Users\/(?!\[user\])/.test(text) || (USER_RE && new RegExp(USER_RE.source, 'i').test(text))) {
    throw new Error(`${name} still contains a local path or username; refusing to write it`);
  }
}

function writeOut(name, body) {
  assertClean(name, body);
  mkdirSync(DATA, { recursive: true });
  writeFileSync(join(DATA, name), body.endsWith('\n') ? body : `${body}\n`);
}

// ---- file scope -----------------------------------------------------------

function inScope(rel) {
  if (!SCOPE.some((d) => rel.startsWith(d))) return false;
  if (OUT_OF_SCOPE.some((re) => re.test(rel))) return false;
  if (LOCKFILE.test(rel) || BINARY.test(rel)) return false;
  try {
    const abs = join(ROOT, rel);
    if (!statSync(abs).isFile()) return false;
    return !readFileSync(abs).includes(0); // NUL byte: binary
  } catch {
    return false;
  }
}

const listed = git(ROOT, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
const files = [...new Set(listed)].filter(inScope).sort();

// ---- attribution ------------------------------------------------------------

const ctx = loadContext(ROOT, {});
let analyzed = [];
for (const rel of files) {
  const res = attributeFile(ctx, rel);
  if (!res) continue;
  analyzed.push({ rel, res, s: summarize(res) });
}
const lineCount = (s) => s.agent + s.modified + s.human + s.unknown;
analyzed.sort((a, b) => (lineCount(b.s) - lineCount(a.s)) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

// ---- city.json --------------------------------------------------------------

const totals = { agent: 0, modified: 0, human: 0, unknown: 0 };
for (const { s } of analyzed) for (const k of Object.keys(totals)) totals[k] += s[k];
const attributable = totals.agent + totals.modified + totals.human;
const agentShare = attributable ? Number(((totals.agent + totals.modified) / attributable).toFixed(4)) : 0;

const city = {
  repo: basename(ROOT),
  generated: new Date().toISOString(),
  totals: { ...totals, attributable, agentShare },
  files: analyzed.map(({ rel, s }) => ({
    path: rel, lines: lineCount(s), agent: s.agent, modified: s.modified, human: s.human, unknown: s.unknown,
  })),
};
writeOut('city.json', JSON.stringify(city, null, 2));

// ---- files.json -------------------------------------------------------------

const filesOut = {};
for (const { rel, res } of analyzed) {
  const byEvent = new Map();
  for (const r of res) {
    if (!r.event || (r.kind !== 'agent' && r.kind !== 'modified')) continue;
    const cur = byEvent.get(r.event.idx) || { ev: r.event, n: 0 };
    cur.n++;
    byEvent.set(r.event.idx, cur);
  }
  let top = null;
  for (const c of byEvent.values()) {
    const better = !top || c.n > top.n
      || (c.n === top.n && (c.ev.ts > top.ev.ts || (c.ev.ts === top.ev.ts && c.ev.idx < top.ev.idx)));
    if (better) top = c;
  }
  filesOut[rel] = {
    topPrompt: top ? promptOf(top.ev) : null,
    model: top ? (shortModel(top.ev.model) || null) : null,
    preview: res
      .filter((r) => r.kind !== 'trivial')
      .slice(0, 7)
      .map((r) => ({ n: r.line, kind: KIND[r.kind], text: clip(scrub(r.text.trim()), 90) })),
  };
}
writeOut('files.json', JSON.stringify({ files: filesOut }, null, 2));

// ---- blame.txt / why.txt / labels.json (one window of src/attribute.js) ----

const winSrc = readFileSync(join(ROOT, WIN_FILE), 'utf8').split('\n');
const anchor = winSrc.findIndex((l) => l.startsWith('export function attributeFile'));
if (anchor < 0) throw new Error(`no attributeFile definition found in ${WIN_FILE}`);
const START = anchor + 1;
const END = START + WIN_LEN - 1;
const winRes = analyzed.find((a) => a.rel === WIN_FILE)?.res;
if (!winRes) throw new Error(`${WIN_FILE} was not attributed`);
const win = winRes.slice(START - 1, END);

// Same columns and separators as cmdBlame in src/commands/blame.js, with the prompt column privacy-processed.
const w = String(END).length;
let lastKey = null;
const blameText = win.map((r) => {
  const key = r.event ? `${r.event.idx}` : r.kind;
  const label = pad(who(r), 18);
  let note = '';
  if (r.event && key !== lastKey) note = promptCell(r.event, 38);
  else if (r.event) note = '〃';
  else if (r.blame && !r.blame.uncommitted && r.kind !== 'trivial') note = `${r.blame.commit.slice(0, 8)} ${date(r.blame.authorTime)}`;
  lastKey = key;
  return `${dim(String(r.line).padStart(w))} ${label} ${dim(pad(note, 40))} │ ${scrub(r.text)}`;
}).join('\n');
writeOut('blame.txt', blameText);

// A line a subagent wrote, so its prompt can be shown. Prefer one inside the blame window; the
// window's own events may all come from the maintainer's session, in which case take the first
// subagent-written line of the file (the `why` label is still a real, runnable command).
const isSubAgentLine = (r) => r.kind === 'agent' && r.event?.subagent === true;
const whyRow = win.find(isSubAgentLine)
  ?? winRes.find((r) => isSubAgentLine(r) && !r.text.trim().startsWith('import '));
if (!whyRow) throw new Error(`no subagent-written agent line in ${WIN_FILE}`);
const WHY_LINE = whyRow.line;
const e = whyRow.event;
const whyText = [
  `${WIN_FILE}:${WHY_LINE}  ${scrub(whyRow.text.trim())}`,
  '',
  `Written by an agent (${whyRow.match} match, ${whyRow.confidence} confidence)`,
  `  agent     ${e.source}${e.subagent ? ' (subagent)' : ''} · ${shortModel(e.model) || 'unknown model'} · ${e.tool}`,
  `  when      ${new Date(e.ts).toLocaleString()}`,
  `  session   ${e.sessionId || '—'}`,
  `  transcript ${e.transcript ? basename(e.transcript) : '—'}`,
  ...(e.userModified ? ['  note      you modified this edit when approving it'] : []),
  '',
  'Prompt',
  `  ${promptOf(e) || '(no prompt captured)'}`,
  '',
  ...(e.source === 'claude' && e.sessionId ? [`Resume it:  claude --resume ${e.sessionId}`] : []),
].join('\n');
writeOut('why.txt', scrub(whyText));

writeOut('labels.json', JSON.stringify({
  blame: `npx agentblame ${WIN_FILE}:${START}-${END}`,
  why: `npx agentblame why ${WIN_FILE}:${WHY_LINE}`,
}, null, 2));

// ---- blame.json: the same window as blame.txt, structured for the Blame tab -----

const blameRows = win.map((r) => {
  const e = r.event;
  return {
    n: r.line,
    kind: r.kind,
    model: e ? (shortModel(e.model) || null) : null,
    session: e?.sessionId ? String(e.sessionId).slice(0, 8) : null,
    prompt: e ? promptOf(e) : null,
    text: scrub(r.text),
  };
});
writeOut('blame.json', JSON.stringify(blameRows, null, 2));

// ---- pr.md: an example `agentblame pr` report, rendered by the real renderMarkdown ----
// prReport() needs a git range, so the report is built here from city.json's per-file totals for the
// six largest files, in the same shape prReport returns. The section is labelled as an example.

const PR_FILES = 6;
const prRows = analyzed.slice(0, PR_FILES).map(({ rel, s }) => {
  const agent = s.agent + s.modified;
  const added = agent + s.human + s.unknown;
  return { file: rel, added, agent, human: s.human, unknown: s.unknown, trivial: s.trivial, agentShare: added ? agent / added : 0 };
});
const prSum = (k) => prRows.reduce((acc, row) => acc + row[k], 0);
const prAdded = prSum('added');
const prAgent = prSum('agent');
const prHuman = prSum('human');
const prReport = {
  range: { spec: 'example', base: 'example', head: 'HEAD', baseSha: '', headSha: '' },
  lines: { added: prAdded, agent: prAgent, human: prHuman, unknown: prSum('unknown'), trivial: prSum('trivial') },
  agentShare: prAdded ? prAgent / prAdded : 0,
  knownShare: prAdded ? (prAgent + prHuman) / prAdded : null,
  coverageStart: Number.isFinite(ctx.coverageStart) ? ctx.coverageStart : null,
  files: prRows,
};
writeOut('pr.md', renderMarkdown(prReport, { noPrompts: true }));

// ---- stats.txt --------------------------------------------------------------

const all = { agent: 0, modified: 0, human: 0, unknown: 0, trivial: 0 };
const promptAgg = new Map();
const modelAgg = new Map();
for (const { res, s } of analyzed) {
  for (const k of Object.keys(all)) all[k] += s[k];
  for (const r of res) {
    if (!r.event) continue;
    const key = `${r.event.sessionId}\u0000${r.event.subagent === true}\u0000${r.event.prompt}`;
    const p = promptAgg.get(key) || { ev: r.event, lines: 0 };
    p.lines++;
    promptAgg.set(key, p);
    const m = shortModel(r.event.model) || r.event.source;
    modelAgg.set(m, (modelAgg.get(m) || 0) + 1);
  }
}
const attr = all.agent + all.modified + all.human;
const share = attr ? (all.agent + all.modified) / attr : 0;
const bar = (x) => { const n = Math.round(x * 30); return '█'.repeat(n) + '░'.repeat(30 - n); };

const statsLines = [];
statsLines.push(`${bold(`${pct(share)} of attributable lines were written by agents`)}  ${bar(share)}`);
statsLines.push(dim(`  ${all.agent} agent · ${all.modified} agent-then-human-edited · ${all.human} human · ${all.unknown} before transcripts began · ${all.trivial} trivial (excluded)`));
if (Number.isFinite(ctx.coverageStart)) {
  statsLines.push(dim(`  transcript coverage starts ${new Date(ctx.coverageStart).toISOString().slice(0, 10)}; older lines count as unknown, not human`));
}

const prompts = [...promptAgg.entries()]
  .sort((a, b) => (b[1].lines - a[1].lines) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  .map(([, p]) => p);
if (prompts.length) {
  statsLines.push('', bold('Prompts that produced the most surviving code'));
  for (const p of prompts.slice(0, 5)) {
    const text = promptCell(p.ev, 70, '(no prompt)');
    statsLines.push(`  ${magenta(String(p.lines).padStart(6))} lines  ${pad(text, 70)} ${dim(shortModel(p.ev.model) || p.ev.source)}`);
  }
}

const topFiles = analyzed
  .filter((a) => a.s.attributable > 0)
  .sort((a, b) => ((b.s.agent + b.s.modified) - (a.s.agent + a.s.modified)) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
if (topFiles.length) {
  statsLines.push('', bold('Most agent-written files'));
  for (const { rel, s } of topFiles.slice(0, 5)) {
    const fShare = (s.agent + s.modified) / s.attributable;
    statsLines.push(`  ${pad(rel, 50)} ${bar(fShare)} ${pct(fShare).padStart(6)} ${dim(`of ${s.attributable}`)}`);
  }
}

const models = [...modelAgg.entries()].sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
if (models.length) statsLines.push('', `${bold('By model')}  ${models.map(([m, n]) => `${m} ${n}`).join(dim(' · '))}`);
writeOut('stats.txt', scrub(statsLines.join('\n')));

// ---- bench.json -------------------------------------------------------------

const bench = JSON.parse(readFileSync(join(ROOT, 'bench', 'results.json'), 'utf8'));
const benchOut = {
  generated: bench.generated,
  seeds: bench.seeds,
  scenarios: (bench.scenarios || []).map((s) => ({
    id: s.id, name: s.name, description: s.description, lines: s.lines, precision: s.precision,
    recall: s.recall, kindAccuracy: s.kindAccuracy, humanAsAI: s.humanAsAI,
  })),
  overall: {
    lines: bench.overall?.lines ?? null,
    precision: bench.overall?.precision ?? null,
    recall: bench.overall?.recall ?? null,
    kindAccuracy: bench.overall?.kindAccuracy ?? null,
    humanAsAI: bench.overall?.humanAsAI ?? null,
  },
  ...(bench.heldout ? { heldout: bench.heldout } : {}),
};
writeOut('bench.json', JSON.stringify(benchOut, null, 2));

console.log(`gen-data: ${analyzed.length} files, ${attributable} attributable lines, ${(agentShare * 100).toFixed(1)}% agent-written -> ${DATA}`);
