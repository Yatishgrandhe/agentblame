#!/usr/bin/env node
// Performance benchmark: agentblame on a big git history with many sessions.
// Zero dependencies. Everything it generates is invented; it never reads ~/.claude.
//
//   node bench/perf/run.js --preset small  --work DIR --out small.json
//   node bench/perf/run.js --preset large  --work DIR --src /path/to/base --label base --out base.json
//   node bench/perf/run.js --preset large  --work DIR --src . --label new --out new.json --profile
//   node bench/perf/run.js --compare base.json new.json     # equality of every command's output
//
// What it does
//   1. Generates (once per preset+seed, then reuses) a synthetic repo with `git fast-import`
//      and synthetic Claude Code transcripts that match its history (see generate()).
//   2. Runs the CLI of --src as a subprocess for each command, cold and warm cache, under
//      /usr/bin/time -l (peak RSS), and hashes each command's stdout so two source trees
//      can be compared for identical output.
//   3. In a child process, splits loadContext into walk / read / parse / cache write /
//      cache read (fs vs JSON.parse) / build index, and `stats` into git-blame time vs JS time.
//   4. With --profile, repeats `stats` and `blame` under `node --cpu-prof` and attributes the
//      samples to buckets (git subprocess by caller, fuzzyMatch, cache, parse, ...).
//
// Run it behind the shared memory gate for anything above `small`.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync,
  statSync, writeFileSync, writeSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const GEN_VERSION = 3; // bump when the generator output changes, so stale datasets regenerate

const PRESETS = {
  //          commits  files long longLines sessions  MB of transcripts
  small:  { commits: 600,   files: 120,  long: 3,  longLines: 3000, sessions: 60,   mb: 6 },
  medium: { commits: 3000,  files: 600,  long: 6,  longLines: 3200, sessions: 400,  mb: 60 },
  large:  { commits: 10000, files: 1500, long: 12, longLines: 3500, sessions: 1500, mb: 400 },
  huge:   { commits: 20000, files: 1500, long: 16, longLines: 4000, sessions: 1500, mb: 800 },
};

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) o[k] = true;
      else { o[k] = next; i++; }
    } else o._.push(a);
  }
  return o;
}

// ---------------------------------------------------------------- rng + text
function mulberry32(a) {
  return function next() {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, a) => a[Math.floor(r() * a.length)];
const randInt = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));

const NOUNS = ['order', 'cart', 'invoice', 'record', 'session', 'token', 'cache', 'batch', 'entry', 'report', 'queue', 'metric', 'profile', 'ledger', 'widget', 'route', 'client', 'schema', 'job', 'event'];
const VERBS = ['fetch', 'load', 'parse', 'build', 'render', 'compute', 'merge', 'filter', 'resolve', 'validate', 'format', 'flush', 'collect', 'sanitize', 'normalize', 'index'];
const PROPS = ['total', 'count', 'status', 'label', 'price', 'size', 'index', 'owner', 'region', 'score', 'limit', 'hint'];
const WORDS = ['refresh', 'stale', 'values', 'before', 'retry', 'after', 'timeout', 'skip', 'empty', 'rows', 'keep', 'cached', 'pending', 'apply', 'defaults', 'once', 'per', 'request', 'drop', 'legacy', 'fallback', 'handle', 'ensure', 'window', 'budget'];
const INDENTS = ['', '', '  ', '  ', '    ', '    ', '      '];
const TRIVIAL = ['', '}', '});', '};', ']', ')', 'else {', 'return;', 'break;'];
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const ident = (r) => pick(r, NOUNS) + pick(r, ['', 'Ids', 'List', 'Map', 'Count']) + (r() < 0.5 ? randInt(r, 2, 9999) : '');
const words = (r, lo, hi) => Array.from({ length: randInt(r, lo, hi) }, () => pick(r, WORDS)).join(' ');
const TEMPLATES = [
  (r) => `function ${pick(r, VERBS)}${cap(pick(r, NOUNS))}(${ident(r)}, ${ident(r)}) {`,
  (r) => `const ${ident(r)} = ${pick(r, VERBS)}${cap(pick(r, NOUNS))}(${ident(r)}.${pick(r, PROPS)});`,
  (r) => `let ${ident(r)} = ${ident(r)}.${pick(r, PROPS)} || ${randInt(r, 2, 99999)};`,
  (r) => `if (${ident(r)}.${pick(r, PROPS)} > ${randInt(r, 2, 99999)}) {`,
  (r) => `return ${ident(r)}.${pick(r, PROPS)} * ${randInt(r, 2, 999)};`,
  (r) => `const ${ident(r)} = { ${pick(r, PROPS)}: ${ident(r)}, ${pick(r, PROPS)}: ${randInt(r, 2, 99999)} };`,
  (r) => `// ${words(r, 4, 8)}`,
  (r) => `${ident(r)}.${pick(r, PROPS)} = ${pick(r, VERBS)}${cap(pick(r, NOUNS))}(${ident(r)});`,
  (r) => `for (const ${ident(r)} of ${ident(r)}.${pick(r, PROPS)}) {`,
  (r) => `def ${pick(r, VERBS)}_${pick(r, NOUNS)}(${ident(r)}, ${ident(r)}):`,
  (r) => `${ident(r)} = ${pick(r, VERBS)}_${pick(r, NOUNS)}(${ident(r)}, ${randInt(r, 2, 99999)})`,
  (r) => `const ${ident(r)} = '${pick(r, WORDS)}-${pick(r, NOUNS)}-${randInt(r, 1, 99999)}';`,
  (r) => `logger.debug('${words(r, 3, 6)}', { ${pick(r, PROPS)}: ${ident(r)}.${pick(r, PROPS)} });`,
];
function codeLine(r) {
  if (r() < 0.12) return pick(r, TRIVIAL);
  return pick(r, INDENTS) + pick(r, TEMPLATES)(r);
}
function lightEdit(r, text) {
  const m = [...text.matchAll(/\b[A-Za-z_][A-Za-z0-9_]{3,}\b|\b\d{2,5}\b/g)];
  if (!m.length) return text + ' // tweak';
  const x = pick(r, m);
  const repl = /^\d+$/.test(x[0]) ? String(randInt(r, 2, 99999)) : pick(r, NOUNS);
  return text.slice(0, x.index) + repl + text.slice(x.index + x[0].length);
}
const sentence = (r, lo, hi) => {
  const w = ['please', 'update', 'the', 'handler', 'so', 'that', 'it', 'retries', 'when', 'queue', 'is', 'empty', 'and', 'add', 'a', 'test', 'for', 'ledger', 'rows', 'fix', 'flaky', 'timeout', 'in', 'report', 'builder', 'refactor', 'cache', 'keys', 'to', 'use', 'the', 'new', 'schema', 'explain', 'why', 'batch', 'jobs', 'stall', ...WORDS, ...NOUNS];
  const s = Array.from({ length: randInt(r, lo, hi) }, () => pick(r, w)).join(' ');
  return cap(s) + '.';
};
const hex = (r, n) => Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(r() * 16)]).join('');

// ---------------------------------------------------------------- generation
class ChunkWriter {
  constructor(path) { this.fd = openSync(path, 'w'); this.parts = []; this.size = 0; }
  write(s) { this.parts.push(s); this.size += s.length; if (this.size > (1 << 20)) this.flush(); }
  flush() { if (this.parts.length) { writeSync(this.fd, Buffer.from(this.parts.join(''))); this.parts = []; this.size = 0; } }
  close() { this.flush(); closeSync(this.fd); }
}

function generate(P, dataDir, log) {
  const t0 = Date.now();
  rmSync(dataDir, { recursive: true, force: true });
  const repo = join(dataDir, 'repo');
  const claudeDir = join(dataDir, 'claude');
  mkdirSync(repo, { recursive: true });
  mkdirSync(claudeDir, { recursive: true });
  const rng = mulberry32(P.seed);
  const realRepo = (execFileSync('git', ['init', '-q', '-b', 'main', repo]), repo);
  const root = execFileSync('realpath', [realRepo], { encoding: 'utf8' }).trim();
  const projDir = join(claudeDir, root.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(projDir, { recursive: true });

  // ---- file set
  const DIRS = ['src/core', 'src/api', 'src/ui', 'src/lib', 'src/jobs', 'services/billing', 'services/auth', 'tools', 'scripts', 'tests/unit', 'tests/e2e'];
  const state = new Map(); // rel -> string[]
  const longFiles = [];
  const names = [];
  for (let i = 0; i < P.files; i++) {
    const isLong = i < P.long;
    const rel = isLong ? `src/core/big-${String(i).padStart(2, '0')}.js` : `${DIRS[i % DIRS.length]}/mod-${i}.${i % 7 === 0 ? 'py' : 'js'}`;
    names.push({ rel, isLong });
    if (isLong) longFiles.push(rel);
  }
  const initial = names.filter((n, i) => i < Math.floor(P.files * 0.85) || n.isLong);
  const later = names.filter((n) => !initial.includes(n)); // created during the history
  for (const n of initial) {
    const len = n.isLong ? randInt(rng, P.longLines, P.longLines + 600) : randInt(rng, 20, 160);
    state.set(n.rel, Array.from({ length: len }, () => codeLine(rng)));
  }

  const T0 = Date.parse('2026-03-01T00:00:00Z');   // transcripts start here
  const STEP = 15 * 60 * 1000;                     // one commit per 15 minutes
  const AUTHORS = ['Ada Lovelace', 'Grace Hopper', 'Alan Turing', 'Edsger Dijkstra', 'Barbara Liskov'];

  // ---- fast-import stream
  const streamPath = join(dataDir, 'stream.fi');
  const out = new ChunkWriter(streamPath);
  const dataBlock = (s) => `data ${Buffer.byteLength(s)}\n${s}\n`;
  const fileBlock = (rel, lines) => `M 100644 inline ${rel}\n${dataBlock(lines.length ? lines.join('\n') + '\n' : '')}`;
  const commitHead = (i, ts, msg) => {
    const a = AUTHORS[i % AUTHORS.length];
    const who = `${a} <${a.split(' ')[0].toLowerCase()}@example.invalid> ${Math.floor(ts / 1000)} +0000`;
    return `commit refs/heads/main\nmark :${i + 1}\nauthor ${who}\ncommitter ${who}\n${dataBlock(msg)}`;
  };
  out.write(commitHead(0, T0 - 40 * 86400000, 'initial import') + [...state].map(([r, l]) => fileBlock(r, l)).join('') + '\n');

  // ---- transcripts
  const S = P.sessions;
  const bytesPerSession = Math.floor((P.mb * 1e6) / (S * 1.15)); // other projects take ~13% on top
  const models = ['claude-sonnet-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'];
  const PROMPTS = Array.from({ length: 40 }, () => sentence(rng, 8, 40));
  const bigPaste = Array.from({ length: 6 }, () => Array.from({ length: 150 }, () => sentence(rng, 8, 20)).join(' '));
  let sess = null;
  let toolN = 0;
  const startSession = (idx, projRoot, dir) => ({
    idx, root: projRoot, dir, sid: `perf-${hex(rng, 8)}-${hex(rng, 4)}-${hex(rng, 4)}-${hex(rng, 12)}`, model: pick(rng, models),
    parts: [], bytes: 0, last: null, ts: 0, events: 0, prompts: 0,
  });
  const emit = (s, obj) => { const line = JSON.stringify(obj) + '\n'; s.parts.push(line); s.bytes += line.length; };
  const envelope = (s, type, ts, message, extra = {}) => {
    const uuid = `${s.idx}-${s.parts.length}-${hex(rng, 6)}`;
    const o = { parentUuid: s.last, isSidechain: false, userType: 'external', cwd: s.root, sessionId: s.sid, version: '2.1.0', gitBranch: 'main', type, message, uuid, timestamp: new Date(ts).toISOString(), ...extra };
    s.last = uuid;
    return o;
  };
  const prompt = (s, ts) => {
    s.prompts++;
    const text = rng() < 0.08 ? pick(rng, bigPaste) : pick(rng, PROMPTS) + ' ' + sentence(rng, 5, 30);
    emit(s, envelope(s, 'user', ts, { role: 'user', content: text }));
    s.prompt = text; s.promptTs = ts;
  };
  const catN = (lines, from) => lines.map((l, i) => `${String(from + i).padStart(6)}\u2192${l}`).join('\n');
  // Bulk filler: most bytes in real sessions are Read results and assistant text, not edits.
  const bulk = (s, target, ts) => {
    const stop = s.bytes + target;
    let t = ts;
    while (s.bytes < stop) {
      t += randInt(rng, 2000, 20000);
      const x = rng();
      if (x < 0.5) {
        const keys = [...state.keys()];
        const rel = pick(rng, keys);
        const ls = state.get(rel);
        const n = Math.min(ls.length, randInt(rng, 30, 400));
        const from = randInt(rng, 0, Math.max(0, ls.length - n));
        const slice = ls.slice(from, from + n);
        const id = `toolu_${++toolN}`;
        emit(s, envelope(s, 'assistant', t, { role: 'assistant', model: s.model, content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: join(s.root, rel), offset: from + 1, limit: n } }], usage: { input_tokens: 3, output_tokens: 90 } }));
        emit(s, envelope(s, 'user', t + 400, { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: catN(slice, from + 1) }] }, {
          toolUseResult: { type: 'text', file: { filePath: join(s.root, rel), content: slice.join('\n'), numLines: n, startLine: from + 1, totalLines: ls.length } },
        }));
      } else if (x < 0.75) {
        const kind = rng() < 0.3 ? 'thinking' : 'text';
        const body = Array.from({ length: randInt(rng, 3, 40) }, () => sentence(rng, 8, 24)).join(' ');
        emit(s, envelope(s, 'assistant', t, { role: 'assistant', model: s.model, content: [kind === 'text' ? { type: 'text', text: body } : { type: 'thinking', thinking: body, signature: hex(rng, 64) }], usage: { input_tokens: 12, output_tokens: body.length >> 2 } }));
      } else if (x < 0.9) {
        const id = `toolu_${++toolN}`;
        const outp = Array.from({ length: randInt(rng, 10, 80) }, () => `${pick(rng, ['PASS', 'ok', 'FAIL', 'warn'])} ${codeLine(rng).trim()} (${randInt(rng, 1, 900)}ms)`).join('\n');
        emit(s, envelope(s, 'assistant', t, { role: 'assistant', model: s.model, content: [{ type: 'tool_use', id, name: 'Bash', input: { command: `npm test -- --filter ${pick(rng, NOUNS)}`, description: 'Run tests' } }] }));
        emit(s, envelope(s, 'user', t + 3000, { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: outp }] }, { toolUseResult: { stdout: outp, stderr: '', interrupted: false, isImage: false } }));
      } else {
        const id = `toolu_${++toolN}`;
        const outp = Array.from({ length: randInt(rng, 5, 60) }, () => `${pick(rng, [...state.keys()])}:${randInt(rng, 1, 3000)}:${codeLine(rng).trim()}`).join('\n');
        emit(s, envelope(s, 'assistant', t, { role: 'assistant', model: s.model, content: [{ type: 'tool_use', id, name: 'Grep', input: { pattern: pick(rng, NOUNS), output_mode: 'content' } }] }));
        emit(s, envelope(s, 'user', t + 300, { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: outp }] }, { toolUseResult: { mode: 'content', numLines: 20, content: outp } }));
      }
    }
    return t;
  };
  const closeSession = (s) => {
    if (!s) return;
    if (s.bytes < bytesPerSession) bulk(s, bytesPerSession - s.bytes, s.ts + 5000);
    writeFileSync(join(s.dir, `${s.sid}.jsonl`), s.parts.join(''));
    s.parts = [];
  };

  // An edit tool pair. `ops` = {p, removed, added} against `before`.
  const hunkOf = (before, p, r, A) => {
    const b = before.slice(Math.max(0, p - 3), p);
    const a = before.slice(p + r, p + r + 3);
    const oldStart = Math.max(0, p - 3) + 1;
    return {
      oldStart, oldLines: b.length + r + a.length, newStart: oldStart, newLines: b.length + A.length + a.length,
      lines: [...b.map((l) => ' ' + l), ...before.slice(p, p + r).map((l) => '-' + l), ...A.map((l) => '+' + l), ...a.map((l) => ' ' + l)],
    };
  };
  const editEvent = (s, ts, rel, before, p, r, A, after, forceTool) => {
    const abs = join(s.root, rel);
    const id = `toolu_${++toolN}`;
    const h = hunkOf(before, p, r, A);
    const tool = forceTool || (r > 0 && r === A.length && rng() < 0.2 ? 'Bash' : before.length <= 160 && rng() < 0.1 ? 'Write' : 'Edit');
    let input; let result;
    if (tool === 'Bash') {
      input = { command: `sed -i '' 's/${pick(rng, NOUNS)}/${pick(rng, NOUNS)}/' ${abs}`, description: 'Rewrite lines in place' };
      result = { stdout: '', stderr: '', interrupted: false, isImage: false, bashEditDiff: { files: [{ filePath: abs, hunks: [h] }] } };
    } else if (tool === 'Write') {
      const content = after.join('\n') + '\n';
      input = { file_path: abs, content };
      result = { type: 'update', filePath: abs, content, structuredPatch: [h], userModified: false, originalFile: before.join('\n') + '\n' };
    } else {
      input = { file_path: abs, old_string: before.slice(p, p + Math.max(r, 1)).join('\n'), new_string: A.join('\n'), replace_all: false };
      result = { filePath: abs, oldString: input.old_string, newString: input.new_string, originalFile: null, structuredPatch: [h], userModified: false, replaceAll: false };
    }
    emit(s, envelope(s, 'assistant', ts, { role: 'assistant', model: s.model, content: [{ type: 'tool_use', id, name: tool, input }], usage: { input_tokens: 5, output_tokens: 200 } }));
    emit(s, envelope(s, 'user', ts + 2000, { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: tool === 'Bash' ? '' : `The file ${abs} has been updated.` }] }, { toolUseResult: result }));
    s.events++;
  };
  const createEvent = (s, ts, rel, lines) => {
    const abs = join(s.root, rel);
    const id = `toolu_${++toolN}`;
    const content = lines.join('\n') + '\n';
    emit(s, envelope(s, 'assistant', ts, { role: 'assistant', model: s.model, content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: abs, content } }] }));
    emit(s, envelope(s, 'user', ts + 2000, { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `File created successfully at: ${abs}` }] }, { toolUseResult: { type: 'create', filePath: abs, content, structuredPatch: [] } }));
    s.events++;
  };

  // ---- the history
  let laterLeft = later.slice();
  const longSet = new Set(longFiles);
  const keysOf = () => [...state.keys()];
  let keys = keysOf();
  const pickFile = () => (rng() < 0.15 && longFiles.length ? pick(rng, longFiles) : pick(rng, keys));
  const perSession = P.commits / S;
  let agentCommits = 0, humanCommits = 0, eventsTotal = 0;
  const gap = Math.floor(bytesPerSession / Math.max(2, perSession * 0.7 + 1));
  let curIdx = -1;

  for (let i = 1; i <= P.commits; i++) {
    const ts = T0 + i * STEP;
    const si = Math.min(S - 1, Math.floor(((i - 1) * S) / P.commits));
    if (si !== curIdx) {
      closeSession(sess);
      sess = startSession(si, root, projDir);
      sess.ts = ts - 3 * STEP;
      prompt(sess, sess.ts);
      curIdx = si;
    }
    const x = rng();
    const touched = new Map(); // rel -> lines after the commit
    const note = [];
    if (laterLeft.length && rng() < laterLeft.length / (P.commits - i + 1) * 1.5) {
      // A new file, written by an agent (70%) or a person.
      const n = laterLeft.shift();
      const lines = Array.from({ length: randInt(rng, 20, 160) }, () => codeLine(rng));
      state.set(n.rel, lines); keys = keysOf(); touched.set(n.rel, lines);
      if (rng() < 0.7) { bulk(sess, gap, ts - 400000); createEvent(sess, ts - 120000 - randInt(rng, 0, 60000), n.rel, lines); agentCommits++; eventsTotal++; note.push('add'); }
      else humanCommits++;
    } else if (x < 0.7) {
      // Agent edits 1-3 files, sometimes followed by a human tweak before the commit.
      agentCommits++;
      if (rng() < 0.25) prompt(sess, ts - 600000);
      const nf = randInt(rng, 1, 3);
      for (let k = 0; k < nf; k++) {
        const rel = pickFile();
        const before = touched.get(rel) || state.get(rel);
        const r = Math.min(before.length, rng() < 0.45 ? 0 : randInt(rng, 1, 8));
        const kind = rng();
        const p = kind < 0.15 ? before.length : randInt(rng, 0, Math.max(0, before.length - r));
        const nAdd = r ? Math.max(1, r + randInt(rng, -1, 2)) : randInt(rng, 3, 25);
        const A = Array.from({ length: nAdd }, () => codeLine(rng));
        const after = before.slice(0, p).concat(A, before.slice(p + r));
        bulk(sess, gap, ts - 500000 + k * 1000);
        editEvent(sess, ts - 200000 + k * 20000 - randInt(rng, 0, 10000), rel, before, p, r, A, after);
        eventsTotal++;
        const fin = after.slice();
        if (rng() < 0.12) { // human tweak of some agent lines before the commit -> "modified"
          for (let q = 0; q < randInt(rng, 1, 3); q++) { const j = p + Math.floor(rng() * A.length); fin[j] = lightEdit(rng, fin[j]); }
        }
        state.set(rel, fin); touched.set(rel, fin);
      }
    } else {
      // Human edit: insert a few lines or light-edit existing ones.
      humanCommits++;
      const nf = randInt(rng, 1, 2);
      for (let k = 0; k < nf; k++) {
        const rel = pickFile();
        const fin = (touched.get(rel) || state.get(rel)).slice();
        if (rng() < 0.5) fin.splice(randInt(rng, 0, fin.length), 0, ...Array.from({ length: randInt(rng, 1, 8) }, () => codeLine(rng)));
        else for (let q = 0; q < randInt(rng, 1, 3); q++) { const j = Math.floor(rng() * fin.length); fin[j] = lightEdit(rng, fin[j]); }
        state.set(rel, fin); touched.set(rel, fin);
      }
    }
    sess.ts = ts;
    out.write(commitHead(i, ts, `change ${i}: ${sentence(rng, 3, 7)}`) + [...touched].map(([r, l]) => fileBlock(r, l)).join('') + '\n');
  }
  closeSession(sess);
  out.close();

  // ---- other projects: transcripts the default run must skip (--deep reads them)
  const otherN = Math.max(2, Math.round(S * 0.15));
  let otherBytes = 0;
  for (let k = 0; k < otherN; k++) {
    const dir = join(claudeDir, `-Users-synthetic-other${k % 12}`);
    mkdirSync(dir, { recursive: true });
    const s = startSession(100000 + k, `/Users/synthetic/other${k % 12}`, dir);
    prompt(s, T0 + k * 3600000);
    bulk(s, bytesPerSession * 0.9, T0 + k * 3600000 + 1000);
    otherBytes += s.bytes;
    writeFileSync(join(dir, `${s.sid}.jsonl`), s.parts.join(''));
  }

  // ---- import, check out, leave one uncommitted line in the first long file
  log(`  stream written (${(statSync(streamPath).size / 1e6).toFixed(0)} MB); running git fast-import`);
  const fd = openSync(streamPath, 'r');
  execFileSync('git', ['fast-import', '--quiet'], { cwd: root, stdio: [fd, 'ignore', 'inherit'] });
  closeSync(fd);
  rmSync(streamPath);
  const g = (a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  g(['config', 'gc.auto', '0']);
  g(['reset', '-q', '--hard', 'main']);
  appendFileSync(join(root, longFiles[0]), 'const uncommittedLine = computeBatchTotal(entry.total) + 31337;\n');
  try { g(['commit-graph', 'write', '--reachable']); } catch {}

  let transcriptBytes = 0, transcripts = 0;
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.jsonl')) { transcripts++; transcriptBytes += statSync(p).size; } } };
  walk(claudeDir);
  const manifest = {
    gen: GEN_VERSION, params: P, root, claudeDir, longFiles,
    commits: Number(g(['rev-list', '--count', 'HEAD']).trim()), files: Number(g(['ls-files']).split('\n').filter(Boolean).length),
    transcripts, transcriptBytes, otherBytes, agentCommits, humanCommits, eventsTotal,
    repoBytes: Number(execFileSync('du', ['-sk', join(root, '.git')], { encoding: 'utf8' }).split('\t')[0]) * 1024,
    generatedMs: Date.now() - t0,
  };
  writeFileSync(join(dataDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

// ---------------------------------------------------------------- running the CLI
const TIME = '/usr/bin/time';
function runTimed(nodeArgs, { cwd, env, outFile, input } = {}) {
  const fd = outFile ? openSync(outFile, 'w') : 'ignore';
  const t = process.hrtime.bigint();
  const r = spawnSync(TIME, ['-l', process.execPath, ...nodeArgs], { cwd, env, stdio: ['ignore', fd, 'pipe'], encoding: 'utf8', maxBuffer: 1 << 28 });
  const wallMs = Number(process.hrtime.bigint() - t) / 1e6;
  if (outFile) closeSync(fd);
  const err = r.stderr || '';
  const num = (re) => { const m = err.match(re); return m ? Number(m[1]) : null; };
  return {
    wallMs, status: r.status,
    rssMB: num(/(\d+)\s+maximum resident set size/) / 1048576,
    footprintMB: num(/(\d+)\s+peak memory footprint/) / 1048576,
    userS: num(/([\d.]+)\s+user/), sysS: num(/([\d.]+)\s+sys/),
    stderr: err.split('\n').filter((l) => !/^\s+[\d.]+\s+(real|user|sys)|^\s+\d+\s+[a-z]/.test(l) && !/^\s+[\d.]+ real/.test(l)).join('\n').trim().slice(0, 600),
  };
}
const sha = (file) => createHash('sha1').update(readFileSync(file)).digest('hex').slice(0, 12);
// The map HTML embeds a wall-clock `generated` field; strip it so equal runs hash equal.
const sha_map = (file) => createHash('sha1').update(readFileSync(file, 'utf8').replace(/"generated":"[^"]*"/, '"generated":""')).digest('hex').slice(0, 12);

// ---------------------------------------------------------------- child: phase split
async function childPhases(a) {
  const src = resolve(a.src);
  const imp = (p) => import(pathToFileURL(join(src, 'src', p)).href);
  const [attr, gitm, claude, cachem, norm, walkm] = await Promise.all([imp('attribute.js'), imp('git.js'), imp('sources/claude.js'), imp('cache.js'), imp('normalize.js'), imp('sources/walk.js')]);
  const root = a.root, claudeDir = a.claudeDir;
  const ms = () => performance.now();
  const res = { };
  const opts = { claudeDir, codex: false, opencode: false, notes: false, json: true };

  let t = ms();
  const dirs = claude.projectDirsFor(claudeDir, root);
  const files = dirs.flatMap((d) => [...walkm.walkJsonl(d)]);
  res.walkMs = ms() - t;
  res.transcripts = files.length;
  res.transcriptMB = files.reduce((n, f) => n + statSync(f).size, 0) / 1e6;

  // cold, step by step (no cache involved)
  let readMs = 0, parseMs = 0, evCount = 0;
  for (const f of files) {
    const r0 = ms();
    const text = readFileSync(f, 'utf8');
    const r1 = ms();
    const evs = claude.parseClaudeTranscript(text, f);
    parseMs += ms() - r1; readMs += r1 - r0; evCount += evs.length;
  }
  res.readMs = readMs; res.parseMs = parseMs; res.events = evCount;

  // cold through the public API (writes the cache), then warm
  const cdir = cachem.cacheDir();
  rmSync(cdir, { recursive: true, force: true });
  t = ms(); attr.loadContext(root, opts); res.loadContextColdMs = ms() - t;
  let cacheFiles = existsSync(cdir) ? readdirSync(cdir) : [];
  res.cacheEntries = cacheFiles.length;
  t = ms(); let ctx = attr.loadContext(root, opts); res.loadContextWarmMs = ms() - t;

  // warm, step by step: cache file read vs JSON.parse vs index build
  const blobs = [];
  t = ms(); for (const f of cacheFiles) blobs.push(readFileSync(join(cdir, f), 'utf8')); res.cacheFsReadMs = ms() - t;
  res.cacheMB = blobs.reduce((n, b) => n + b.length, 0) / 1e6;
  t = ms(); let evs = 0; for (const b of blobs) evs += JSON.parse(b).events.length; res.cacheJsonParseMs = ms() - t;
  blobs.length = 0;
  t = ms(); const loaded = claude.loadClaudeEvents(claudeDir, { root, cache: true }); res.loadClaudeEventsWarmMs = ms() - t;
  t = ms(); const c2 = attr.buildContext(root, loaded); res.buildContextMs = ms() - t;
  res.eventsInRepo = c2.events.length;
  res.hashKeys = c2.byHash.size;
  res.poolLines = [...c2.byPath.values()].reduce((n, l) => n + l.length, 0);
  res.maxPoolLines = Math.max(0, ...[...c2.byPath.values()].map((l) => l.length));
  ctx = c2;

  // `stats` split: git blame (serial) vs everything else per file
  const SKIP = /(^|\/)(node_modules|vendor|dist|build|\.next|coverage)\/|(\.lock|-lock\.json|\.min\.js|\.map|\.svg|\.png|\.jpg|\.jpeg|\.gif|\.ico|\.pdf|\.woff2?)$/i;
  let list = gitm.trackedFiles(root).filter((f) => !SKIP.test(f));
  const cap = a.attrFiles ? Number(a.attrFiles) : Infinity;
  if (list.length > cap) list = list.slice(0, cap);
  let blameMs = 0, attrMs = 0, lines = 0, kinds = {};
  const per = [];
  for (const rel of list) {
    const b0 = ms(); const bl = gitm.blame(root, rel); const b1 = ms();
    const r = attr.attributeFile(ctx, rel, { blameLines: bl }); const b2 = ms();
    blameMs += b1 - b0; attrMs += b2 - b1;
    if (r) { lines += r.length; for (const x of r) kinds[x.kind] = (kinds[x.kind] || 0) + 1; }
    per.push({ rel, lines: r ? r.length : 0, blameMs: b1 - b0, attrMs: b2 - b1 });
  }
  res.stats = { files: list.length, lines, kinds, blameMs, attributeMs: attrMs };
  res.slowFiles = per.sort((x, y) => (y.blameMs + y.attrMs) - (x.blameMs + x.attrMs)).slice(0, 8).map((p) => ({ ...p, blameMs: Math.round(p.blameMs), attrMs: Math.round(p.attrMs) }));
  res.heapMB = process.memoryUsage().heapUsed / 1048576;
  res.maxRssMB = process.resourceUsage().maxRSS / 1024; // node reports KB
  console.log(JSON.stringify(res));
}

async function childNotes(a) {
  const src = resolve(a.src);
  const gitm = await import(pathToFileURL(join(src, 'src/git.js')).href);
  const t = performance.now();
  const notes = gitm.readNotes(a.root);
  console.log(JSON.stringify({ readNotesMs: performance.now() - t, notes: notes.size }));
}

// ---------------------------------------------------------------- cpu profile summary
function summarizeProfile(file, wallMs) {
  const p = JSON.parse(readFileSync(file, 'utf8'));
  const nodes = new Map(p.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of p.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const self = new Map();
  p.samples.forEach((id, i) => self.set(id, (self.get(id) || 0) + (p.timeDeltas[i] || 0)));
  const short = (u) => (u || '').replace(/^file:\/\//, '').replace(/^.*\/(bin|src)\//, '$1/');
  const label = (n) => `${n.callFrame.functionName || '(anon)'} ${short(n.callFrame.url)}:${n.callFrame.lineNumber + 1}`;
  const buckets = new Map(); const fnSelf = new Map();
  const add = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
  const isSrc = (n) => /\/(src|bin)\//.test(n.callFrame.url) && !/node_modules/.test(n.callFrame.url);
  for (const [id, us] of self) {
    const n = nodes.get(id);
    const path = []; for (let c = id; c !== undefined; c = parent.get(c)) path.push(nodes.get(c));
    const names = path.map((x) => x.callFrame.functionName);
    let b;
    const sp = names.findIndex((f) => f === 'spawnSync' || f === 'execFileSync');
    if (sp >= 0) {
      const caller = path.slice(sp + 1).find((x) => isSrc(x) && x.callFrame.functionName !== 'git');
      b = `git subprocess, called from ${caller ? caller.callFrame.functionName + ' (' + short(caller.callFrame.url).replace(/^src\//, '') + ')' : '?'}`;
    } else if (names.includes('similarity') || names.includes('trigrams') || names.includes('fuzzyMatch')) b = 'fuzzyMatch (similarity + trigrams)';
    else if (names.includes('cachedTranscript')) {
      b = names[0] === 'parse' || names.includes('parseClaudeTranscript') ? 'parseClaudeTranscript (cold parse)'
        : /JSON\.parse|parse/.test(names[0]) ? 'cache: JSON.parse of entries'
          : /readFileSync|readFileUtf8|read/.test(names.slice(0, 3).join(' ')) ? 'cache/transcript: fs read'
            : /stringify|writeFileSync|writeFileUtf8/.test(names.slice(0, 4).join(' ')) ? 'cache: write' : 'cachedTranscript (other)';
    } else if (names.includes('parseClaudeTranscript')) b = 'parseClaudeTranscript (cold parse)';
    else if (names.includes('buildContext')) b = 'buildContext (hash + index)';
    else if (names.includes('attributeFile')) b = 'attributeFile (pass 1, rest)';
    else if (names.includes('buildMapData') || names.includes('cmdMap')) b = 'map (build + serialise)';
    else if (names.includes('walkJsonl') || names.includes('projectDirsFor')) b = 'walk / readdir';
    else if (/\(idle\)|\(program\)/.test(names[0])) b = names[0];
    else if (/garbage/.test(names[0])) b = '(gc)';
    else b = 'other';
    add(buckets, b, us);
    add(fnSelf, label(n), us);
  }
  const total = [...self.values()].reduce((x, y) => x + y, 0);
  const rows = (m, n) => [...m].sort((x, y) => y[1] - x[1]).slice(0, n).map(([k, v]) => ({ name: k, ms: Math.round(v / 1000), pct: Math.round((v / total) * 1000) / 10 }));
  return { sampledMs: Math.round(total / 1000), wallMs: Math.round(wallMs), buckets: rows(buckets, 14), topSelf: rows(fnSelf, 12) };
}

// ---------------------------------------------------------------- reporting
const f1 = (x) => (x == null || Number.isNaN(x) ? '-' : x.toFixed(1));
function table(rows, cols) {
  const w = cols.map((c) => Math.max(c.h.length, ...rows.map((r) => String(c.f(r)).length)));
  const line = (cells) => cells.map((c, i) => (cols[i].right ? String(c).padStart(w[i]) : String(c).padEnd(w[i]))).join('  ');
  return [line(cols.map((c) => c.h)), line(w.map((n) => '-'.repeat(n))), ...rows.map((r) => line(cols.map((c) => c.f(r))))].join('\n');
}

function compare(fileA, fileB) {
  const A = JSON.parse(readFileSync(fileA, 'utf8')), B = JSON.parse(readFileSync(fileB, 'utf8'));
  let bad = 0;
  const rows = [];
  for (const ca of A.commands) {
    const cb = B.commands.find((c) => c.name === ca.name && c.cache === ca.cache);
    if (!cb) { rows.push({ name: ca.name, cache: ca.cache, same: 'missing' }); bad++; continue; }
    const same = ca.outHash === cb.outHash;
    if (!same) bad++;
    rows.push({ name: ca.name, cache: ca.cache, same: same ? 'EQUAL' : 'DIFFERENT', a: ca.wallMs, b: cb.wallMs, ra: ca.rssMB, rb: cb.rssMB });
  }
  console.log(`${A.meta.label} (${A.meta.srcRev}) vs ${B.meta.label} (${B.meta.srcRev})`);
  console.log(table(rows, [
    { h: 'command', f: (r) => r.name }, { h: 'cache', f: (r) => r.cache }, { h: 'output', f: (r) => r.same },
    { h: `${A.meta.label} s`, f: (r) => f1(r.a / 1000), right: true }, { h: `${B.meta.label} s`, f: (r) => f1(r.b / 1000), right: true },
    { h: 'speedup', f: (r) => (r.a && r.b ? (r.a / r.b).toFixed(2) + 'x' : '-'), right: true },
    { h: `${A.meta.label} MB`, f: (r) => f1(r.ra), right: true }, { h: `${B.meta.label} MB`, f: (r) => f1(r.rb), right: true },
  ]));
  console.log(bad ? `\n${bad} command(s) differ` : '\nall outputs identical');
  process.exitCode = bad ? 1 : 0;
}

// ---------------------------------------------------------------- main
async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a['child-phases']) return childPhases(a);
  if (a['child-notes']) return childNotes(a);
  if (a.compare) return compare(a.compare, a._[0]);

  const log = (s) => process.stderr.write(s + '\n');
  const presetName = a.preset || 'small';
  const P = { ...(PRESETS[presetName] || (() => { throw new Error(`unknown preset ${presetName}`); })()), seed: Number(a.seed || 20261228) };
  for (const k of ['commits', 'files', 'long', 'sessions', 'mb']) if (a[k]) P[k] = Number(a[k]);
  const scratch = process.env.PERF_SCRATCH || join(tmpdir(), 'agentblame-perf');
  const work = resolve(a.work || scratch);
  const label = a.label || 'run';
  const src = resolve(a.src || join(HERE, '..', '..'));
  const tag = `${presetName}-${createHash('sha1').update(JSON.stringify(P)).digest('hex').slice(0, 6)}`;
  const dataDir = join(work, `data-${tag}`);
  mkdirSync(work, { recursive: true });

  let manifest = null;
  const mf = join(dataDir, 'manifest.json');
  if (!a.regen && existsSync(mf)) { const m = JSON.parse(readFileSync(mf, 'utf8')); if (m.gen === GEN_VERSION && JSON.stringify(m.params) === JSON.stringify(P)) manifest = m; }
  if (!manifest) {
    log(`generating ${presetName} dataset in ${dataDir}`);
    manifest = generate(P, dataDir, log);
    log(`  done in ${(manifest.generatedMs / 1000).toFixed(0)}s: ${manifest.commits} commits, ${manifest.files} files, ${manifest.transcripts} transcripts, ${(manifest.transcriptBytes / 1e6).toFixed(0)} MB, repo ${(manifest.repoBytes / 1e6).toFixed(0)} MB`);
  } else log(`reusing dataset ${dataDir}`);
  if (a['gen-only']) return;

  const root = manifest.root;
  const big = manifest.longFiles[0];
  const cacheHome = join(work, `cache-${label}`);
  const out = join(work, `out-${tag}-${label}`);
  rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
  const emptyCodex = join(work, 'empty-codex'); mkdirSync(emptyCodex, { recursive: true });
  const env = { ...process.env, AGENTBLAME_CLAUDE_DIR: manifest.claudeDir, AGENTBLAME_CODEX_DIR: emptyCodex, OPENCODE_DB: join(work, 'no-opencode.db'), XDG_CACHE_HOME: cacheHome, NO_COLOR: '1', FORCE_COLOR: '0' };
  const cli = join(src, 'bin', 'agentblame.js');
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  let srcRev = 'working-tree';
  try { srcRev = execFileSync('git', ['-C', src, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}

  // Start from a known state: no notes, clean cache.
  try { git(['update-ref', '-d', 'refs/notes/agentblame']); } catch {}
  rmSync(cacheHome, { recursive: true, force: true });

  const only = a.only ? String(a.only).split(',') : null;
  const commands = [];
  const run = (name, args, cache, { hash = sha, profile = false, extraEnv = {} } = {}) => {
    if (only && !only.includes(name)) return null;
    const file = join(out, `${name.replace(/\W+/g, '_')}.${cache}.out`);
    const nodeArgs = [];
    let profDir = null;
    if (profile) { profDir = join(out, `prof-${name.replace(/\W+/g, '_')}-${cache}`); nodeArgs.push('--cpu-prof', `--cpu-prof-dir=${profDir}`, '--cpu-prof-interval=500'); }
    nodeArgs.push(cli, ...args);
    log(`  ${name} (${cache}) ...`);
    const r = runTimed(nodeArgs, { cwd: root, env: { ...env, ...extraEnv }, outFile: file });
    const rec = { name, cache, args: args.join(' '), wallMs: Math.round(r.wallMs), rssMB: Math.round(r.rssMB), footprintMB: Math.round(r.footprintMB), userS: r.userS, sysS: r.sysS, status: r.status, outBytes: statSync(file).size, outHash: hash(file) };
    if (r.status !== 0) rec.stderr = r.stderr;
    if (profDir) { const pf = readdirSync(profDir).find((f) => f.endsWith('.cpuprofile')); if (pf) rec.profile = summarizeProfile(join(profDir, pf), r.wallMs); }
    commands.push(rec);
    log(`    ${(rec.wallMs / 1000).toFixed(1)}s, ${rec.rssMB} MB RSS, exit ${rec.status}`);
    return rec;
  };

  const prof = !!a.profile;
  const bigJson = ['blame', big, '--json'];
  // cold cache first: the cache fills as a side effect of each cold run
  run('blame big file', bigJson, 'cold', { profile: prof });
  run('blame big file', bigJson, 'warm', { profile: prof });
  run('why', ['why', `${big}:1500`, '--json'], 'warm');
  run('stats', ['stats', '--json', '--top', '20'], 'warm', { profile: prof });
  run('map', ['map', '-o', join(out, 'map.html'), '--no-prompts'], 'warm', { hash: () => sha_map(join(out, 'map.html')) });
  run('pr HEAD~100', ['pr', 'HEAD~100', '--json'], 'warm');
  run('notes --dry-run', ['notes', '--dry-run'], 'warm', { profile: prof });
  const noteRange = `HEAD~${Math.min(300, manifest.commits - 2)}..HEAD`;
  // The notes ref is what must match between source trees: the stdout is only a count.
  const notesHash = () => createHash('sha1').update(git(['notes', '--ref=agentblame', 'list'])).digest('hex').slice(0, 12);
  run('notes write (last 300)', ['notes', noteRange], 'warm', { hash: notesHash });
  run('stats with notes', ['stats', '--json', '--top', '20'], 'warm');
  run('blame big file with notes', bigJson, 'warm');
  rmSync(cacheHome, { recursive: true, force: true });
  try { git(['update-ref', '-d', 'refs/notes/agentblame']); } catch {}
  run('stats', ['stats', '--json', '--top', '20'], 'cold', { profile: prof });
  if (a.deep) run('stats --deep', ['stats', '--json', '--deep', '--top', '20'], 'cold');

  // phases (in its own process so the numbers are not skewed by this one)
  let phases = null;
  if (!a['no-phases'] && !only) {
    log('  phases ...');
    rmSync(cacheHome, { recursive: true, force: true });
    const child = spawnSync(TIME, ['-l', process.execPath, fileURLToPath(import.meta.url), '--child-phases', '--src', src, '--root', root, '--claudeDir', manifest.claudeDir, ...(a['attr-files'] ? ['--attrFiles', a['attr-files']] : [])], { env, encoding: 'utf8', maxBuffer: 1 << 28 });
    try { phases = JSON.parse(child.stdout.trim().split('\n').pop()); const m = child.stderr.match(/(\d+)\s+maximum resident set size/); phases.peakRssMB = m ? Math.round(Number(m[1]) / 1048576) : null; }
    catch { log('phases failed: ' + (child.stderr || '').slice(0, 500)); }
    // readNotes cost needs notes present
    try {
      git(['update-ref', '-d', 'refs/notes/agentblame']);
      spawnSync(process.execPath, [cli, 'notes', noteRange], { cwd: root, env, stdio: 'ignore' });
      const n = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child-notes', '--src', src, '--root', root], { env, encoding: 'utf8' });
      if (phases) phases.readNotes = JSON.parse(n.stdout.trim().split('\n').pop());
    } catch {}
    try { git(['update-ref', '-d', 'refs/notes/agentblame']); } catch {}
  }

  const result = {
    meta: { label, src, srcRev, preset: presetName, params: P, node: process.version, git: git(['--version']).trim(), platform: `${process.platform} ${process.arch}`, date: new Date().toISOString() },
    dataset: { commits: manifest.commits, files: manifest.files, longFiles: manifest.longFiles.length, bigFile: big, transcripts: manifest.transcripts, transcriptMB: Math.round(manifest.transcriptBytes / 1e5) / 10, repoMB: Math.round(manifest.repoBytes / 1e5) / 10, agentEventsWritten: manifest.eventsTotal },
    commands, phases,
  };
  if (a.out) writeFileSync(a.out, JSON.stringify(result, null, 2));

  // ---- print
  console.log(`\nagentblame perf - ${label} (${srcRev}) - preset ${presetName}`);
  console.log(`dataset: ${manifest.commits} commits, ${manifest.files} files (${manifest.longFiles.length} long), ${manifest.transcripts} transcripts = ${(manifest.transcriptBytes / 1e6).toFixed(0)} MB, repo ${(manifest.repoBytes / 1e6).toFixed(0)} MB; ${result.meta.node}, ${result.meta.git}\n`);
  console.log(table(commands, [
    { h: 'command', f: (r) => r.name }, { h: 'cache', f: (r) => r.cache }, { h: 'wall s', f: (r) => f1(r.wallMs / 1000), right: true },
    { h: 'user s', f: (r) => f1(r.userS), right: true }, { h: 'sys s', f: (r) => f1(r.sysS), right: true },
    { h: 'peak RSS MB', f: (r) => r.rssMB, right: true }, { h: 'exit', f: (r) => r.status, right: true }, { h: 'output', f: (r) => r.outHash },
  ]));
  if (phases) {
    const p = phases;
    console.log('\nloadContext phases (claude only, no notes)');
    console.log(table([
      ['walk (readdir)', p.walkMs, `${p.transcripts} transcripts, ${f1(p.transcriptMB)} MB`],
      ['cold: read transcripts', p.readMs, ''],
      ['cold: parseClaudeTranscript', p.parseMs, `${p.events} events`],
      ['cold: whole loadContext (incl. cache write)', p.loadContextColdMs, ''],
      ['warm: cache fs read', p.cacheFsReadMs, `${f1(p.cacheMB)} MB in ${p.cacheEntries} entries`],
      ['warm: cache JSON.parse', p.cacheJsonParseMs, ''],
      ['warm: loadClaudeEvents', p.loadClaudeEventsWarmMs, ''],
      ['build index (buildContext)', p.buildContextMs, `${p.eventsInRepo} events in repo, ${p.hashKeys} hashes, ${p.poolLines} pool lines (max ${p.maxPoolLines}/file)`],
      ['warm: whole loadContext', p.loadContextWarmMs, ''],
    ].map(([n, ms, note]) => ({ n, ms, note })), [{ h: 'phase', f: (r) => r.n }, { h: 'ms', f: (r) => Math.round(r.ms), right: true }, { h: 'note', f: (r) => r.note }]));
    console.log(`\nstats split: ${p.stats.files} files, ${p.stats.lines} lines: git blame ${(p.stats.blameMs / 1000).toFixed(1)}s, attributeFile ${(p.stats.attributeMs / 1000).toFixed(1)}s  kinds ${JSON.stringify(p.stats.kinds)}`);
    console.log('slowest files:', p.slowFiles.map((s) => `${basename(s.rel)} ${s.lines}L blame ${s.blameMs}ms attr ${s.attrMs}ms`).join('; '));
    if (p.readNotes) console.log(`readNotes: ${Math.round(p.readNotes.readNotesMs)} ms for ${p.readNotes.notes} notes`);
    console.log(`phases process: peak RSS ${p.peakRssMB} MB`);
  }
  for (const c of commands) if (c.profile) {
    console.log(`\nprofile: ${c.name} (${c.cache}): sampled ${c.profile.sampledMs} ms of ${c.profile.wallMs} ms wall`);
    console.log(table(c.profile.buckets, [{ h: 'bucket', f: (r) => r.name }, { h: 'ms', f: (r) => r.ms, right: true }, { h: '%', f: (r) => r.pct, right: true }]));
  }
}

main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
