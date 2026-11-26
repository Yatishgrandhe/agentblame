#!/usr/bin/env node
// Attribution accuracy benchmark. Run with: npm run bench
//
//   node bench/run.js                  development seeds (used for tuning) -> bench/results.json
//   node bench/run.js --heldout        held-out seeds (report once, never tune on them) -> bench/results.heldout.json
//   node bench/run.js --sensitivity    also run the no-anchor pass (adds a sensitivity table)
//   node bench/run.js --docs           rewrite docs/BENCHMARK.md from the saved results, no runs
//
// Builds synthetic git repos with fake Claude Code transcripts, runs
// loadContext/attributeFile from src/, and compares each line's predicted kind
// with the ground truth the harness recorded while building the file.
// Every run also regenerates docs/BENCHMARK.md from the results files on disk.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadContext, attributeFile } from '../src/attribute.js';
import { mulberry32 } from './gen.js';
import { BenchRepo } from './repo.js';
import { SCENARIOS } from './scenarios.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SEEDS = 20;
const RESAMPLES = 1000;
const CI_SEED = 20260601; // fixed bootstrap PRNG seed, so the intervals reproduce exactly
const WANT_SENSITIVITY = process.argv.includes('--sensitivity');
const AI_KINDS = new Set(['agent', 'modified']);
const METRICS = ['precision', 'recall', 'kindAccuracy', 'humanAsAI'];

// Development seeds are 1000*(scenario+1) + k + 1 for k in 0..19: S1 uses 1001..1020,
// S10 uses 10001..10020. Held-out seeds use the same numbers plus 1,000,000, so no
// held-out seed equals a development seed. (Plain 1001..1020 would collide with S1.)
const SPLITS = {
  dev: { label: 'Development', offset: 0, file: 'results.json' },
  heldout: { label: 'Held-out', offset: 1_000_000, file: 'results.heldout.json' },
};
const SPLIT = process.argv.includes('--heldout') ? 'heldout' : 'dev';

const newAcc = () => ({ lines: 0, tp: 0, fp: 0, fn: 0, kindOk: 0, humanLines: 0, unknown: 0, predTrivial: 0 });

/** Score one repo: every scored file, every non-trivial truth line. */
function scoreRepo(repo, acc) {
  const ctx = loadContext(repo.root, { claudeDir: repo.claudeDir, codex: false, notes: false, cache: false });
  if (!ctx.events.length) throw new Error('no transcript events were discovered');
  for (const [rel, f] of repo.files) {
    if (!f.scored) continue;
    const res = attributeFile(ctx, rel);
    if (!res || res.length !== f.lines.length) throw new Error(`line count mismatch in ${rel}`);
    f.lines.forEach((truth, i) => {
      if (truth.label === 'trivial') return;
      const pred = res[i].kind;
      const tPos = AI_KINDS.has(truth.label);
      const pPos = AI_KINDS.has(pred);
      acc.lines++;
      if (tPos && pPos) acc.tp++;
      else if (!tPos && pPos) acc.fp++;
      else if (tPos && !pPos) acc.fn++;
      if (pred === truth.label) acc.kindOk++;
      if (truth.label === 'human') acc.humanLines++;
      if (pred === 'unknown') acc.unknown++;
      if (pred === 'trivial') acc.predTrivial++;
    });
  }
}

const r4 = (x) => (x == null || Number.isNaN(x) ? null : Number(x.toFixed(4)));

function metrics(acc) {
  return {
    lines: acc.lines,
    precision: r4(acc.tp + acc.fp ? acc.tp / (acc.tp + acc.fp) : null),
    recall: r4(acc.tp + acc.fn ? acc.tp / (acc.tp + acc.fn) : null),
    kindAccuracy: r4(acc.lines ? acc.kindOk / acc.lines : null),
    humanAsAI: r4(acc.humanLines ? acc.fp / acc.humanLines : null),
  };
}

function merge(into, from) {
  for (const k of Object.keys(into)) into[k] += from[k];
  return into;
}

const pool = (list) => list.reduce((a, b) => merge(a, b), newAcc());

/** Per scenario, the accumulator for each seed: [{ sc, seeds: [acc, ...] }]. */
function runSuite({ noAnchor, offset }) {
  return SCENARIOS.map((sc, si) => {
    const seeds = [];
    for (let k = 0; k < SEEDS; k++) {
      const seed = offset + 1000 * (si + 1) + k + 1;
      const acc = newAcc();
      const repo = new BenchRepo({ noAnchor });
      try {
        const rng = mulberry32(seed);
        repo.anchor(mulberry32(seed + 500_000));
        sc.run(repo, rng);
        if (!repo.isClean()) throw new Error(`${sc.id} seed ${seed}: working tree not clean after commits`);
        scoreRepo(repo, acc);
      } finally {
        repo.cleanup();
      }
      seeds.push(acc);
    }
    return { sc, seeds };
  });
}

/**
 * Percentile bootstrap over seeds. Each resample draws the scenario's 20 seeds
 * with replacement; the overall interval pools the resampled counts of all
 * scenarios in that same resample. A metric undefined in a resample (zero
 * denominator) is skipped for that resample.
 */
function bootstrap(perScenario) {
  const rng = mulberry32(CI_SEED);
  const draws = () => Object.fromEntries(METRICS.map((m) => [m, []]));
  const record = (d, m) => { for (const k of METRICS) if (m[k] != null) d[k].push(m[k]); };
  const scDraws = perScenario.map(() => draws());
  const ovDraws = draws();
  for (let b = 0; b < RESAMPLES; b++) {
    const total = newAcc();
    perScenario.forEach(({ seeds }, si) => {
      const acc = newAcc();
      for (let j = 0; j < seeds.length; j++) merge(acc, seeds[Math.floor(rng() * seeds.length)]);
      record(scDraws[si], metrics(acc));
      merge(total, acc);
    });
    record(ovDraws, metrics(total));
  }
  const interval = (xs) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, c) => a - c);
    const q = (p) => s[Math.round(p * (s.length - 1))];
    return [q(0.025), q(0.975)];
  };
  const intervals = (d) => Object.fromEntries(METRICS.map((k) => [k, interval(d[k])]));
  return { scenarios: scDraws.map(intervals), overall: intervals(ovDraws) };
}

function summarizeSplit(perScenario) {
  const boot = bootstrap(perScenario);
  const row = (acc, ci) => {
    const m = metrics(acc);
    return {
      lines: m.lines,
      precision: m.precision, precisionCI: ci.precision,
      recall: m.recall, recallCI: ci.recall,
      kindAccuracy: m.kindAccuracy, kindAccuracyCI: ci.kindAccuracy,
      humanAsAI: m.humanAsAI, humanAsAICI: ci.humanAsAI,
      unknownShare: r4(acc.lines ? acc.unknown / acc.lines : null),
    };
  };
  const scenarios = perScenario.map(({ sc, seeds }, si) => ({
    id: sc.id, name: sc.name, description: sc.description,
    ...row(pool(seeds), boot.scenarios[si]),
  }));
  const overall = row(pool(perScenario.flatMap((p) => p.seeds)), boot.overall);
  return { scenarios, overall };
}

function summarizeSensitivity(perScenario) {
  const row = (acc) => {
    const m = metrics(acc);
    return { kindAccuracy: m.kindAccuracy, humanAsAI: m.humanAsAI, unknownShare: r4(acc.lines ? acc.unknown / acc.lines : null) };
  };
  return {
    scenarios: perScenario.map(({ sc, seeds }) => ({ id: sc.id, name: sc.name, ...row(pool(seeds)) })),
    overall: row(pool(perScenario.flatMap((p) => p.seeds))),
  };
}

// Two decimals for small nonzero values (e.g. 0.05%), one decimal otherwise.
const pct = (x) => {
  if (x == null) return 'n/a';
  const v = 100 * x;
  return `${v > 0 && v < 1 ? v.toFixed(2) : v.toFixed(1)}%`;
};

/** "99.0% (98.7–99.2)" when a CI is present, the bare value otherwise. */
const cell = (v, ci) => (v == null ? 'n/a' : ci ? `${pct(v)} (${pct(ci[0])}–${pct(ci[1])})` : pct(v));

function consoleTable(res) {
  const head = '| Scenario | Lines | Precision | Recall | Kind accuracy | Human as AI |\n|---|---:|---:|---:|---:|---:|';
  const row = (label, s) => `| ${label} | ${s.lines} | ${cell(s.precision, s.precisionCI)} | ${cell(s.recall, s.recallCI)} | ${cell(s.kindAccuracy, s.kindAccuracyCI)} | ${cell(s.humanAsAI, s.humanAsAICI)} |`;
  return [head, ...res.scenarios.map((s) => row(`${s.id} ${s.name}`, s)), row('**Overall**', res.overall)].join('\n');
}

function resultTable(res) {
  const head = '| Scenario | Lines | Precision | Recall | Kind accuracy | Human as AI |\n|---|---:|---:|---:|---:|---:|';
  const row = (label, s) => `| ${label} | ${s.lines} | ${cell(s.precision, s.precisionCI)} | ${cell(s.recall, s.recallCI)} | ${cell(s.kindAccuracy, s.kindAccuracyCI)} | ${cell(s.humanAsAI, s.humanAsAICI)} |`;
  return [head, ...res.scenarios.map((s) => row(`${s.id} ${s.name}`, s)), row('**Overall**', res.overall)].join('\n');
}

function beforeAfterTable(after, before) {
  const head = '| Scenario | Precision (before → after) | Recall (before → after) | Kind accuracy (before → after) | Human as AI (before → after) |\n|---|---:|---:|---:|---:|';
  const pair = (b, a, k) => `${cell(b[k], b[`${k}CI`])} → ${cell(a[k], a[`${k}CI`])}`;
  const row = (label, a, b) => `| ${label} | ${pair(b, a, 'precision')} | ${pair(b, a, 'recall')} | ${pair(b, a, 'kindAccuracy')} | ${pair(b, a, 'humanAsAI')} |`;
  const byId = new Map(before.scenarios.map((s) => [s.id, s]));
  const rows = after.scenarios.map((s) => row(`${s.id} ${s.name}`, s, byId.get(s.id)));
  rows.push(row('**Overall**', after.overall, before.overall));
  return [head, ...rows].join('\n');
}

function sensitivityTable(sens) {
  const head = '| Scenario | Kind accuracy | Human as AI | Lines predicted `unknown` |\n|---|---:|---:|---:|';
  const row = (label, s) => `| ${label} | ${pct(s.kindAccuracy)} | ${pct(s.humanAsAI)} | ${pct(s.unknownShare)} |`;
  return [head, ...sens.scenarios.map((s) => row(`${s.id} ${s.name}`, s)), row('**Overall**', sens.overall)].join('\n');
}

const readResults = (name) => {
  const p = join(HERE, name);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
};

function writeDocs() {
  const dev = readResults('results.json');
  const heldout = readResults('results.heldout.json');
  const before = readResults('results.before.json');
  if (!dev) throw new Error('bench/results.json is missing; run node bench/run.js first');
  const scenarioList = SCENARIOS.map((s) => `- **${s.id} ${s.name}.** ${s.description}`).join('\n');
  const heldoutSection = heldout
    ? `${resultTable(heldout)}

Generated ${heldout.generated}, ${heldout.runtimeSeconds} s. Seeds ${heldout.seedFormula}.`
    : '_The held-out split has not been run yet (`node bench/run.js --heldout`)._';
  const beforeSections = before
    ? `### Development split

${beforeAfterTable(dev, before.dev)}

### Held-out split

${heldout ? beforeAfterTable(heldout, before.heldout) : '_Held-out results not available._'}

Before = the code before this work (\`bench/results.before.json\`). After = the shipped code.`
    : '_No before numbers recorded._';
  const unknownLine = [
    `development ${pct(dev.overall.unknownShare)}`,
    heldout ? `held-out ${pct(heldout.overall.unknownShare)}` : null,
  ].filter(Boolean).join(', ');
  const rejected = readResults('results.rejected-token-rule.json');
  const rejectedSection = rejected && before
    ? (() => {
      const head = '| Split | Scenario | Precision | Recall | Kind accuracy | Human as AI |\n|---|---|---:|---:|---:|---:|';
      const pair = (b, a, k) => `${cell(b[k], b[`${k}CI`])} → ${cell(a[k], a[`${k}CI`])}`;
      const rowFor = (split, label, b, a) => `| ${split} | ${label} | ${pair(b, a, 'precision')} | ${pair(b, a, 'recall')} | ${pair(b, a, 'kindAccuracy')} | ${pair(b, a, 'humanAsAI')} |`;
      const rows = [];
      for (const [split, key] of [['Development, floor 0.85', 'dev'], ['Held-out, floor 0.85', 'heldout']]) {
        const b = before[key], a = rejected[key];
        if (!b || !a) continue;
        rows.push(rowFor(split, 'S5 Human edits after the agent', b.scenarios.find((s) => s.id === 'S5'), a.scenarios.find((s) => s.id === 'S5')));
        rows.push(rowFor(split, '**Overall**', b.overall, a.overall));
      }
      return `Before → rejected token rule. Not shipped.\n\n${head}\n${rows.join('\n')}`;
    })()
    : '';
  const sensSection = dev.sensitivity
    ? `## Sensitivity: without the coverage anchor

The same development run with no anchor session. Human files predate all transcripts, so
their lines fall into \`unknown\`. The numbers are from the same code as the development results above.

${sensitivityTable(dev.sensitivity)}

`
    : '';
  const doc = `# Attribution accuracy benchmark

This benchmark measures how often \`agentblame\` gets the author of a line right
on controlled, synthetic histories. It is produced by \`npm run bench\` (development
seeds) and \`node bench/run.js --heldout\` (held-out seeds), both in \`bench/run.js\`.
Raw numbers are in \`bench/results.json\` (development) and \`bench/results.heldout.json\`
(held-out). Pre-change numbers for both splits are in \`bench/results.before.json\`.

Last development run: ${dev.generated}, ${SEEDS} seeds per scenario, ${dev.runtimeSeconds} s.

## Methodology

**Two splits.** The development split (seeds ${dev.seedFormula}) is the only split used
to design and tune the tool. The held-out split (seeds ${SPLITS.heldout.offset} plus the same formula) shares no seed
with it. Held-out numbers are reported once per change, after tuning is finished.

**Bootstrap confidence intervals.** Every precision, recall, kind-accuracy and
human-as-AI figure has a 95% percentile interval from ${RESAMPLES} bootstrap resamples. A
resample draws each scenario's ${SEEDS} seeds with replacement and recomputes the metric from
the pooled counts. The overall interval is computed from the same resamples, pooling
all scenarios. The PRNG seed is fixed (${CI_SEED}), so intervals reproduce exactly. A
seed is the unit of resampling, so intervals reflect variation across generated
repositories, not variation within one file.

## What is measured

For every line of every file in the test repos, the benchmark knows what really
wrote it (an agent edit, an agent edit a person later lightly changed, or a
person). It then runs the public API (\`loadContext\` and \`attributeFile\`) and
compares the predicted kind with the truth. Blank lines, lone braces, \`else {\`
and \`return;\` are excluded from every number.

- **Precision**: of the lines predicted \`agent\` or \`modified\`, the share that were really written by an agent (agent or modified).
- **Recall**: of the lines an agent really wrote, the share predicted \`agent\` or \`modified\`.
- **Kind accuracy**: the share of lines whose predicted kind exactly equals the truth (\`agent\`, \`modified\` or \`human\`). A prediction of \`unknown\` or \`trivial\` counts as wrong here.
- **Human as AI**: lines a person wrote that were predicted \`agent\` or \`modified\`, divided by all lines a person wrote.

Overall numbers pool the counts of all scenarios and seeds. They are not averages of scenario rates.

## How the data is built

- Each seed gets a fresh temporary git repository and a fresh temporary transcript
  directory. Both are deleted afterward.
- Every transcript line uses the shape read by \`src/sources/claude.js\`: user prompts,
  assistant \`tool_use\` blocks for \`Edit\`, \`Write\` and \`Bash\`, and tool results. Results carry a
  \`toolUseResult\` with \`structuredPatch\` (or \`type: "create"\` for new files), computed
  from a real line diff of the before and after text. Scenario S4 omits \`toolUseResult\`. Scenario S10 writes its file with a Bash heredoc and returns a plain result.
- Files are written to disk at the simulated time, and each change is committed
  with \`GIT_AUTHOR_DATE\` and \`GIT_COMMITTER_DATE\`. The session clock starts at
  2026-06-01T09:00Z and advances by minutes. Pre-session human code is committed
  on 2026-05-30 and the coverage anchor on 2026-05-27.
- Code lines come from word lists and templates in JavaScript and Python style,
  15 to 60 characters, roughly 15% trivial. Within a repo, generated lines are
  unique unless a scenario deliberately repeats them (S9).
- Ground truth: agent-written lines are \`agent\`. Lines a person lightly edited are
  \`modified\` (one identifier or literal changed). Lines a person fully rewrote are
  \`human\` (the harness checks that the new line shares less than half its trigrams with
  the old one, using its own measure, not the tool's). Formatting changes keep the label.

### Coverage anchor

Every scenario repo first gets an unrelated agent session five days before the
session. It writes \`scripts/env-check.js\`. That file is **excluded from scoring**.
Its only purpose is to make transcript coverage start before the human-written
files. Without it, every human line committed before the session is reported as
\`unknown\`, the tool's label for lines that predate all transcripts. See the
sensitivity section below for the effect.

## Scenarios

${scenarioList}

## Results

### Development split (${SEEDS} seeds per scenario, 95% bootstrap CI)

${resultTable(dev)}

### Held-out split (${SEEDS} seeds per scenario, 95% bootstrap CI)

${heldoutSection}

## Before and after

The attempted token rule (below) was reverted after the held-out check, so the
shipped code is the code measured as "before". The tables here should show identical
numbers. They are regenerated from the runs to confirm that.

${beforeSections}

## The attempted token rule (rejected)

Trigram Dice misses short lines with one changed identifier. That is the S5 recall
gap. A token-level rule was tried as a second route to a fuzzy match: lines are split into
tokens at identifier, number, string and operator boundaries, and token similarity is
\`1 − (token edit distance / longer token count)\`. The rule also required at least 4
tokens per line, and for lines under 8 tokens a single substituted token. The same-file
and time rules were unchanged. It is recorded in \`bench/results.rejected-token-rule.json\`.

1. **Development, specified floor 0.75.** S5 recall 91.3% → 100.0%, but S5 human-as-AI
   2.0% → 14.2% (interval 8.1–20.9%), and overall human-as-AI 0.05% → 0.36%. Failed the
   development gate, so the floor was not used.
2. **Development, floor 0.85.** Chosen on development seeds, after a small screen on S5
   only (floors 0.75 to 0.90, minimum tokens 4 to 6). S5 recall 91.3% → 94.9%, S5
   human-as-AI 2.0% → 4.0%. Every point estimate fell inside the before interval, so it passed the gate.
3. **Held-out, floor 0.85, run once.** S5 recall 90.8% → 94.5%, but S5 precision
   99.91% → 99.67% (below the before interval's lower bound), S5 human-as-AI 0.70% →
   2.80% (above its upper bound, 2.19%), and overall human-as-AI 0.02% → 0.07% (above
   its upper bound, 0.05%). Failed the gate, so the change was reverted.

Why it fails: the false positives are human full rewrites that differ from some agent
line in the same file by one identifier or literal. A light edit has the same shape,
so no token-count threshold separates them on this data. The synthetic generator uses a
small vocabulary of templates, which probably makes such neighbours more common than
in real code. That is a caveat on the size of the effect, not a reason the rule would
pass on real code.

${rejectedSection}

Percentages are shown for readability; the JSON files hold the same values as fractions.
S1 and S6 have no person-written lines in the scored files, so "Human as AI" is not defined (n/a).
In S6 the formatter rewrites the agent's lines, and the person's contribution is formatting only.

## Unknown lines

Lines predicted \`unknown\` are not counted as AI, so they never add to precision,
recall or human-as-AI. They do count as wrong in kind accuracy, because the
truth for person-written lines is \`human\`. Share of evaluated lines predicted
\`unknown\` (overall): ${unknownLine}.

${sensSection}## Caveats

- **Synthetic data.** Code lines are generated from templates and word lists, not
  taken from real projects. Real code has more repeated idioms, so both false
  matches and missed matches may differ in practice.
- **Transcripts are written by the harness.** They follow the schema
  \`src/sources/claude.js\` reads, not logs from real Claude Code sessions. If the real
  format differs in ways not covered here, real results will differ.
- **One model name, one edit style.** Every edit says \`claude-sonnet-5-5\`. Attribution
  does not read the model, but the edit patterns are simple (single-file, one tool
  call per change, no subagents, no MultiEdit). The only Bash writes are the heredoc
  file creations in S10.
- **Human edits are simulated.** Light edits rename or change one token. Full
  rewrites are random lines. Real human edits are usually larger or more mixed.
- **Small samples.** Each scenario has ${SEEDS} seeds and 40 to 120 line files. The
  bootstrap intervals show seed-level variation; per-scenario intervals are wide.
- **The anchor is a design choice.** It makes pre-session human lines classifiable.
  Run \`node bench/run.js --sensitivity\` to see results without it (about twice the runtime).
- **One change was tried and rejected.** The token rule was designed after seeing S5
  fail on development seeds. The specified floor (0.75) failed the development gate. A
  floor of 0.85, chosen on development seeds, passed development and failed on the
  held-out split, which is the fair test. It was reverted, so the shipped code is unchanged.

## Reproduce

\`\`\`sh
npm run bench                 # development split
node bench/run.js --heldout   # held-out split
\`\`\`

Each run rewrites its results file and this document. Runtime is about ${Math.ceil(dev.runtimeSeconds)} s per split on the machine that produced it.
`;
  const out = join(ROOT, 'docs', 'BENCHMARK.md');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, doc);
  return out;
}


function main() {
  if (process.argv.includes('--docs')) {
    console.log(`Wrote ${writeDocs()}`);
    return;
  }
  const t0 = Date.now();
  const split = SPLITS[SPLIT];
  const perScenario = runSuite({ noAnchor: false, offset: split.offset });
  const generated = new Date().toISOString();
  const { scenarios, overall } = summarizeSplit(perScenario);
  const result = {
    split: SPLIT,
    label: split.label,
    generated,
    seeds: SEEDS,
    seedFormula: `${split.offset} + 1000 * (scenario + 1) + k + 1, k = 0..${SEEDS - 1}`,
    ci: { level: 0.95, method: 'percentile bootstrap, resampling seeds with replacement within each scenario', resamples: RESAMPLES, prngSeed: CI_SEED },
    scenarios,
    overall,
  };
  if (WANT_SENSITIVITY) {
    result.sensitivity = summarizeSensitivity(runSuite({ noAnchor: true, offset: split.offset }));
  }
  result.runtimeSeconds = Number(((Date.now() - t0) / 1000).toFixed(1));

  console.log(`\n## agentblame attribution benchmark (${split.label.toLowerCase()} split)\n`);
  console.log(consoleTable(result));
  console.log('');

  const file = join(HERE, split.file);
  writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
  const docPath = writeDocs();
  console.log(`Wrote ${file} and ${docPath}`);
  console.log(`Total runtime: ${result.runtimeSeconds} s`);
}

main();
