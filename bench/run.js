#!/usr/bin/env node
// Attribution accuracy benchmark. Run with: npm run bench
//
//   node bench/run.js                  development seeds (used for tuning) -> bench/results.json
//   node bench/run.js --heldout        held-out seeds (report once, never tune on them) -> bench/results.heldout.json
//   node bench/run.js --sensitivity    also run the no-anchor pass (adds a sensitivity table)
//   node bench/run.js --docs           rewrite docs/BENCHMARK.md from the saved results, no runs
//   node bench/run.js --save-before    run both splits and save them as bench/results.before.json
//                                      (add --also-current when the code under test is also the current code:
//                                      it then writes results.json, results.heldout.json and the docs too)
//
// Options for tuning. None of them writes a result file or the docs:
//   --only S11,S12    run just these scenarios (seeds stay the same as in a full run)
//   --seeds N         N seeds per scenario instead of 20
// Other options:
//   --src DIR         attribute with DIR/src instead of this checkout's src/ (see "Before numbers" below)
//   --jobs N          worker threads (default 3, at most 4 is polite on a shared machine)
//
// Builds synthetic git repos with fake Claude Code transcripts, runs
// loadContext/attributeFile, and compares each line's predicted kind with the
// ground truth the harness recorded while building the file. Scenarios S1-S10
// are the original set; S11 and up are hard cases (bench/hard.js).
// Every full run also regenerates docs/BENCHMARK.md from the results files on disk.
//
// Before numbers: results.before.json holds the numbers of the code before a change.
//   git archive <rev> src package.json | tar -x -C /tmp/base
//   node bench/run.js --save-before --src /tmp/base

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { mulberry32 } from './gen.js';
import { ALL_SCENARIOS, LEGACY_COUNT, KINDS, newAcc, runJob } from './job.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const argv = process.argv.slice(2);
const has = (name) => argv.includes(name);
const value = (name) => {
  const i = argv.indexOf(name);
  if (i >= 0) return argv[i + 1];
  return argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
};

const DEFAULT_SEEDS = 20;
const SEEDS = value('--seeds') ? Number(value('--seeds')) : DEFAULT_SEEDS;
const ONLY = value('--only') ? new Set(value('--only').split(',').map((x) => x.trim().toUpperCase())) : null;
const JOBS = Math.max(1, Number(value('--jobs') ?? 3));
const SRC_DIR = resolve(value('--src') ?? ROOT);
const RESAMPLES = 1000;
const CI_SEED = 20260601; // fixed bootstrap PRNG seed, so the intervals reproduce exactly
const WANT_SENSITIVITY = has('--sensitivity');
const METRICS = ['precision', 'recall', 'kindAccuracy', 'humanAsAI', 'sessionAccuracy'];
const TUNING_RUN = !!ONLY || SEEDS !== DEFAULT_SEEDS; // such runs print only

if (!Number.isInteger(SEEDS) || SEEDS < 1) throw new Error('--seeds needs a positive integer');
if (ONLY) for (const id of ONLY) if (!ALL_SCENARIOS.some((s) => s.id === id)) throw new Error(`unknown scenario ${id}`);

// Development seeds are 1000*(scenario+1) + k + 1 for k in 0..19: S1 uses 1001..1020,
// S10 uses 10001..10020. Held-out seeds use the same numbers plus 1,000,000, so no
// held-out seed equals a development seed. (Plain 1001..1020 would collide with S1.)
const SPLITS = {
  dev: { label: 'Development', offset: 0, file: 'results.json' },
  heldout: { label: 'Held-out', offset: 1_000_000, file: 'results.heldout.json' },
};
const SPLIT = has('--heldout') ? 'heldout' : 'dev';

const r4 = (x) => (x == null || Number.isNaN(x) ? null : Number(x.toFixed(4)));

function metrics(acc) {
  return {
    lines: acc.lines,
    precision: r4(acc.tp + acc.fp ? acc.tp / (acc.tp + acc.fp) : null),
    recall: r4(acc.tp + acc.fn ? acc.tp / (acc.tp + acc.fn) : null),
    kindAccuracy: r4(acc.lines ? acc.kindOk / acc.lines : null),
    humanAsAI: r4(acc.humanLines ? acc.fp / acc.humanLines : null),
    sessionAccuracy: r4(acc.sessChecked ? 1 - acc.sessWrong / acc.sessChecked : null),
  };
}

function merge(into, from) {
  for (const k of Object.keys(into)) into[k] += from[k];
  return into;
}

const pool = (list) => list.reduce((a, b) => merge(a, b), newAcc());

/** Run all jobs, on worker threads when JOBS > 1. Results come back in job order. */
function runJobs(jobs) {
  if (JOBS <= 1) return jobs.reduce((p, j) => p.then(async (out) => [...out, await runJob({ ...j, srcDir: SRC_DIR })]), Promise.resolve([]));
  return new Promise((resolveAll, reject) => {
    const results = new Array(jobs.length);
    const workers = [];
    let next = 0, done = 0, failed = false;
    const stop = () => workers.forEach((w) => w.terminate());
    const feed = (w) => {
      if (failed || next >= jobs.length) return;
      const id = next++;
      w.postMessage({ ...jobs[id], id, srcDir: SRC_DIR });
    };
    for (let n = 0; n < Math.min(JOBS, jobs.length); n++) {
      const w = new Worker(new URL('./job.js', import.meta.url), { workerData: { benchWorker: true } });
      w.on('message', (m) => {
        if (failed) return;
        if (!m.ok) { failed = true; stop(); reject(new Error(m.error)); return; }
        results[m.id] = m.result;
        if (++done === jobs.length) { stop(); resolveAll(results); } else feed(w);
      });
      w.on('error', (e) => { if (!failed) { failed = true; stop(); reject(e); } });
      workers.push(w);
      feed(w);
    }
  });
}

/** Per selected scenario: { si, sc, seeds: [acc], details: [detail] }, seeds in k order. */
async function runSuite({ noAnchor, offset }) {
  const selected = ALL_SCENARIOS.map((sc, si) => ({ sc, si })).filter(({ sc }) => !ONLY || ONLY.has(sc.id));
  const jobs = [];
  for (const { si } of selected) for (let k = 0; k < SEEDS; k++) jobs.push({ si, seed: offset + 1000 * (si + 1) + k + 1, noAnchor });
  const results = await runJobs(jobs);
  return selected.map(({ sc, si }, n) => {
    const slice = results.slice(n * SEEDS, (n + 1) * SEEDS);
    return { si, sc, seeds: slice.map((r) => r.acc), details: slice.map((r) => r.detail) };
  });
}

/**
 * Percentile bootstrap over seeds. Each resample draws the scenario's seeds
 * with replacement. Returns each scenario's intervals and the pooled counts of
 * every resample, so groups of scenarios can be combined afterwards. A metric
 * undefined in a resample (zero denominator) is skipped for that resample.
 */
function bootstrapGroup(perScenario, prngSeed) {
  const rng = mulberry32(prngSeed);
  const draws = () => Object.fromEntries(METRICS.map((m) => [m, []]));
  const record = (d, m) => { for (const k of METRICS) if (m[k] != null) d[k].push(m[k]); };
  const scDraws = perScenario.map(() => draws());
  const totals = [];
  for (let b = 0; b < RESAMPLES; b++) {
    const total = newAcc();
    perScenario.forEach(({ seeds }, si) => {
      const acc = newAcc();
      for (let j = 0; j < seeds.length; j++) merge(acc, seeds[Math.floor(rng() * seeds.length)]);
      record(scDraws[si], metrics(acc));
      merge(total, acc);
    });
    totals.push(total);
  }
  return { scenarios: scDraws.map(intervalsOf), totals };
}

function interval(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, c) => a - c);
  const q = (p) => s[Math.round(p * (s.length - 1))];
  return [q(0.025), q(0.975)];
}
const intervalsOf = (d) => Object.fromEntries(METRICS.map((k) => [k, interval(d[k])]));
function intervalsOfTotals(totals) {
  const d = Object.fromEntries(METRICS.map((m) => [m, []]));
  for (const t of totals) { const m = metrics(t); for (const k of METRICS) if (m[k] != null) d[k].push(m[k]); }
  return intervalsOf(d);
}

const confusionOf = (details) => {
  const out = {};
  for (const d of details) for (const [t, row] of Object.entries(d.confusion)) for (const [p, n] of Object.entries(row)) {
    out[t] ||= {};
    out[t][p] = (out[t][p] || 0) + n;
  }
  return out;
};

/** Error groups of the whole suite, ranked by lines wrong. */
function rankGroups(perScenario) {
  const all = [];
  for (const { sc, details } of perScenario) {
    const groups = new Map();
    const denom = new Map();
    details.forEach((d, seedIdx) => {
      for (const [k, n] of Object.entries(d.truthByTag)) denom.set(k, (denom.get(k) || 0) + n);
      for (const [k, g] of Object.entries(d.groups)) {
        const e = groups.get(k) || { scenario: sc.id, truth: g.truth, predicted: g.predicted, match: g.match, tag: g.tag, lines: 0, seeds: 0, examples: [] };
        e.lines += g.lines;
        e.seeds++;
        for (const ex of g.examples) if (e.examples.length < 3) e.examples.push(ex);
        groups.set(k, e);
      }
    });
    for (const g of groups.values()) {
      const total = denom.get(`${g.truth}\u0000${g.tag}`) || 0;
      all.push({ ...g, truthLinesWithTag: total, scenarioName: sc.name });
    }
  }
  return all.sort((a, b) => b.lines - a.lines || (a.scenario + a.tag + a.predicted < b.scenario + b.tag + b.predicted ? -1 : 1));
}

function summarizeSplit(perScenario, { detailed }) {
  const legacy = perScenario.filter((p) => p.si < LEGACY_COUNT);
  const hard = perScenario.filter((p) => p.si >= LEGACY_COUNT);
  const bl = legacy.length ? bootstrapGroup(legacy, CI_SEED) : null;
  const bh = hard.length ? bootstrapGroup(hard, CI_SEED + 1) : null;
  const row = (acc, ci) => {
    const m = metrics(acc);
    return {
      lines: m.lines,
      precision: m.precision, precisionCI: ci.precision,
      recall: m.recall, recallCI: ci.recall,
      kindAccuracy: m.kindAccuracy, kindAccuracyCI: ci.kindAccuracy,
      humanAsAI: m.humanAsAI, humanAsAICI: ci.humanAsAI,
      unknownShare: r4(acc.lines ? acc.unknown / acc.lines : null),
      sessionChecked: acc.sessChecked, sessionWrong: acc.sessWrong,
      sessionAccuracy: m.sessionAccuracy, sessionAccuracyCI: ci.sessionAccuracy,
    };
  };
  const scenarios = [];
  for (const [group, boot] of [[legacy, bl], [hard, bh]]) {
    group.forEach(({ sc, seeds, details }, i) => {
      scenarios.push({
        id: sc.id, name: sc.name, group: sc.group || 'Original', description: sc.description,
        ...row(pool(seeds), boot.scenarios[i]),
        ...(detailed ? { confusion: confusionOf(details) } : {}),
      });
    });
  }
  const groupRow = (g, b) => (g.length ? row(pool(g.flatMap((p) => p.seeds)), intervalsOfTotals(b.totals)) : null);
  const both = bl && bh ? bl.totals.map((t, i) => merge({ ...t }, bh.totals[i])) : (bl || bh).totals;
  return {
    scenarios,
    overall: row(pool(perScenario.flatMap((p) => p.seeds)), intervalsOfTotals(both)),
    overallLegacy: groupRow(legacy, bl),
    overallHard: groupRow(hard, bh),
    ...(detailed ? { hardConfusion: confusionOf(hard.flatMap((p) => p.details)), errorGroups: rankGroups(perScenario) } : {}),
  };
}

function summarizeSensitivity(perScenario) {
  const row = (acc) => {
    const m = metrics(acc);
    return { kindAccuracy: m.kindAccuracy, humanAsAI: m.humanAsAI, unknownShare: r4(acc.lines ? acc.unknown / acc.lines : null) };
  };
  const legacy = perScenario.filter((p) => p.si < LEGACY_COUNT);
  const hard = perScenario.filter((p) => p.si >= LEGACY_COUNT);
  const sum = (g) => (g.length ? row(pool(g.flatMap((p) => p.seeds))) : null);
  return {
    scenarios: perScenario.map(({ sc, seeds }) => ({ id: sc.id, name: sc.name, ...row(pool(seeds)) })),
    overall: sum(perScenario), overallLegacy: sum(legacy), overallHard: sum(hard),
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
const sessCell = (s) => (s.sessionChecked ? `${s.sessionWrong} of ${s.sessionChecked}` : '–');

const overallRows = (res) => [
  res.overallLegacy && ['**Overall S1–S10**', res.overallLegacy],
  res.overallHard && [`**Overall hard cases (S${LEGACY_COUNT + 1}–S${ALL_SCENARIOS.length})**`, res.overallHard],
  res.overallLegacy && res.overallHard && ['**Overall, all**', res.overall],
].filter(Boolean);

function resultTable(res) {
  const head = '| Scenario | Lines | Precision | Recall | Kind accuracy | Human as AI | Wrong session |\n|---|---:|---:|---:|---:|---:|---:|';
  const row = (label, s) => `| ${label} | ${s.lines} | ${cell(s.precision, s.precisionCI)} | ${cell(s.recall, s.recallCI)} | ${cell(s.kindAccuracy, s.kindAccuracyCI)} | ${cell(s.humanAsAI, s.humanAsAICI)} | ${sessCell(s)} |`;
  const rows = res.scenarios.map((s) => row(`${s.id} ${s.name}`, s));
  const overalls = overallRows(res).map(([l, s]) => row(l, s));
  if (!res.overallLegacy || !res.overallHard) overalls.push(row('**Overall**', res.overall));
  return [head, ...rows, ...overalls].join('\n');
}

const consoleTable = resultTable;

/** Before = a saved result file; it may predate the hard cases (only S1-S10) and its `overall` may then mean S1-S10. */
const legacyOverallOf = (r) => r.overallLegacy ?? (r.scenarios.length <= LEGACY_COUNT ? r.overall : null);

function beforeAfterTable(after, before) {
  const head = '| Scenario | Precision (before → after) | Recall (before → after) | Kind accuracy (before → after) | Human as AI (before → after) |\n|---|---:|---:|---:|---:|';
  const pair = (b, a, k) => `${b ? cell(b[k], b[`${k}CI`]) : 'n/a'} → ${cell(a[k], a[`${k}CI`])}`;
  const row = (label, a, b) => `| ${label} | ${pair(b, a, 'precision')} | ${pair(b, a, 'recall')} | ${pair(b, a, 'kindAccuracy')} | ${pair(b, a, 'humanAsAI')} |`;
  const byId = new Map(before.scenarios.map((s) => [s.id, s]));
  const rows = after.scenarios.map((s) => row(`${s.id} ${s.name}`, s, byId.get(s.id)));
  const lo = legacyOverallOf(before);
  if (after.overallLegacy) rows.push(row('**Overall S1–S10**', after.overallLegacy, lo));
  if (after.overallHard) rows.push(row('**Overall hard cases**', after.overallHard, before.overallHard));
  rows.push(row('**Overall, all**', after.overall, before.overallLegacy && before.overallHard ? before.overall : null));
  return [head, ...rows].join('\n');
}

function sensitivityTable(sens) {
  const head = '| Scenario | Kind accuracy | Human as AI | Lines predicted `unknown` |\n|---|---:|---:|---:|';
  const row = (label, s) => `| ${label} | ${pct(s.kindAccuracy)} | ${pct(s.humanAsAI)} | ${pct(s.unknownShare)} |`;
  const rows = [head, ...sens.scenarios.map((s) => row(`${s.id} ${s.name}`, s))];
  if (sens.overallLegacy) rows.push(row('**Overall S1–S10**', sens.overallLegacy));
  if (sens.overallHard) rows.push(row('**Overall hard cases**', sens.overallHard));
  rows.push(row('**Overall, all**', sens.overall));
  return rows.join('\n');
}

const code = (t) => `\`\`${String(t).replace(/\s+/g, ' ').slice(0, 110)}\`\``;

function confusionTable(conf) {
  const truths = ['agent', 'modified', 'human'].filter((t) => conf?.[t]);
  const head = `| truth \\ predicted | ${KINDS.join(' | ')} |\n|---|${KINDS.map(() => '---:').join('|')}|`;
  return [head, ...truths.map((t) => `| ${t} | ${KINDS.map((p) => conf[t][p] || 0).join(' | ')} |`)].join('\n');
}

function groupList(groups, limit) {
  return groups.slice(0, limit).map((g, i) => {
    const rate = g.truthLinesWithTag ? ` of ${g.truthLinesWithTag} (${pct(g.lines / g.truthLinesWithTag)})` : '';
    const ex = g.examples.map((e) => `   - ${code(e.text)}${e.original ? ` (agent's line: ${code(e.original)})` : ''}`).join('\n');
    return `${i + 1}. **${g.scenario}** ${g.truth} → ${g.predicted}, match \`${g.match}\`, tag \`${g.tag}\`: **${g.lines}** lines${rate}, in ${g.seeds} of ${SEEDS} seeds\n${ex}`;
  }).join('\n');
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
  const byGroup = new Map();
  for (const s of ALL_SCENARIOS) {
    const g = s.group || 'Original';
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(`- **${s.id} ${s.name}.** ${s.description}`);
  }
  const scenarioList = [...byGroup.entries()].map(([g, items]) => `**${g}**\n\n${items.join('\n')}`).join('\n\n');
  const heldoutSection = heldout
    ? `${resultTable(heldout)}

Generated ${heldout.generated}, ${heldout.runtimeSeconds} s. Seeds ${heldout.seedFormula}. Only totals are kept for this split: no error lists or examples, so it cannot be tuned on.`
    : '_The held-out split has not been run yet (`node bench/run.js --heldout`)._';
  const beforeSections = before
    ? `### Development split

${beforeAfterTable(dev, before.dev)}

### Held-out split

${heldout && before.heldout ? beforeAfterTable(heldout, before.heldout) : '_Held-out results not available._'}

Before = \`bench/results.before.json\`, saved with \`node bench/run.js --save-before --src DIR\` on a copy of the code before the change. After = the current results above. Scenarios missing from the before file show \`n/a\`.`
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
        rows.push(rowFor(split, '**Overall S1–S10**', legacyOverallOf(b), a.overall));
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
  const hardConf = dev.hardConfusion ? `Hard cases pooled (S${LEGACY_COUNT + 1} and up), development split:\n\n${confusionTable(dev.hardConfusion)}\n\n` : '';
  const perScenarioConf = dev.scenarios.filter((s) => s.confusion).map((s) => `<details><summary>${s.id} ${s.name}</summary>\n\n${confusionTable(s.confusion)}\n\n</details>`).join('\n\n');
  const groups = dev.errorGroups || [];
  const errorSection = groups.length
    ? `## Where it goes wrong (development split)

Every line whose predicted kind differs from the truth, grouped by scenario, truth → predicted,
match type (how the tool matched it; \`-\` means no match) and the tag the harness put on the truth
line, ranked by lines wrong. "of N" is the number of lines with that truth and tag, so the rate is
the share of that kind of line that went wrong. A group "(wrong session)" is a line with the right
kind but credited to a different agent session than the one that wrote it. Examples are synthetic.
The ${Math.min(30, groups.length)} largest of ${groups.length} groups:

${groupList(groups, 30)}

The full ranked list is \`errorGroups\` in \`bench/results.json\`.

## Confusion tables (development split)

Rows are the truth, columns the predicted kind, counts are lines (trivial truth lines are excluded).

${hardConf}${perScenarioConf}

`
    : '';
  const doc = `# Attribution accuracy benchmark

This benchmark measures how often \`agentblame\` gets the author of a line right
on controlled, synthetic histories. It is produced by \`npm run bench\` (development
seeds) and \`node bench/run.js --heldout\` (held-out seeds), both in \`bench/run.js\`.
Raw numbers are in \`bench/results.json\` (development) and \`bench/results.heldout.json\`
(held-out). Pre-change numbers for both splits are in \`bench/results.before.json\`.

Last development run: ${dev.generated}, ${dev.seeds} seeds per scenario, ${dev.runtimeSeconds} s.

## Methodology

**Two splits.** The development split (seeds ${dev.seedFormula}) is the only split used
to design and tune the tool. The held-out split (seeds ${SPLITS.heldout.offset} plus the same formula) shares no seed
with it. Held-out numbers are reported once per change, after tuning is finished, and
only as totals (no error lists), so there is nothing to tune on.

**Bootstrap confidence intervals.** Every precision, recall, kind-accuracy,
human-as-AI and session-accuracy figure has a 95% percentile interval from ${RESAMPLES} bootstrap resamples. A
resample draws each scenario's ${dev.seeds} seeds with replacement and recomputes the metric from
the pooled counts. S1–S10 and the hard cases are resampled separately (PRNG seeds ${CI_SEED} and ${CI_SEED + 1}),
so the S1–S10 intervals do not depend on how many hard cases exist; the all-scenario
interval adds the two groups' resampled counts. A seed is the unit of resampling, so
intervals reflect variation across generated repositories, not variation within one file.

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
- **Wrong session**: among agent-written lines the harness knows the session of and the tool credits to an agent, how many are credited to a different session than the one that wrote them ("x of y"). Scenarios whose truth does not record sessions show –.

Overall numbers pool the counts of all scenarios and seeds. They are not averages of scenario rates.
"Overall S1–S10" is the original set, comparable with earlier runs; "Overall hard cases" is S${LEGACY_COUNT + 1} and up.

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
- The hard cases run real git: \`git mv\`, \`git rebase\`, a scripted \`git rebase -i\`,
  \`git commit --amend\`, \`git merge --squash\`, branches and fast-forward merges. The harness checks
  after every build that each file on disk equals the recorded ground truth, and stops if it does not.
- Code lines come from word lists and templates in JavaScript and Python style,
  15 to 60 characters, roughly 15% trivial. Within a repo, generated lines are
  unique unless a scenario deliberately repeats them (S9 and the look-alike cases).
  The formatter scenarios add long calls, imports and object literals and format them
  with a small deterministic formatter in \`bench/format.js\` (prettier-like at 80 columns, black-like at 88).
- Ground truth: agent-written lines are \`agent\`. Lines a person lightly edited are
  \`modified\` (one identifier or literal changed; with several edits, \`modified\` while the harness
  trigram Dice similarity to the old line is at least 0.5). Lines a person fully rewrote are
  \`human\` (the harness checks that the new line shares less than half its trigrams with
  the old one, using its own measure, not the tool's). Reformatting (wrapping, joining,
  splitting, sorting, re-indenting) keeps the label. Moving a line keeps the label of whoever wrote the text.
  Truth lines carry a tag naming the reason, and agent lines the session that wrote them.
  Debatable rules are marked "Debatable" in the scenario text below.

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

### Development split (${dev.seeds} seeds per scenario, 95% bootstrap CI)

${resultTable(dev)}

### Held-out split (${heldout ? heldout.seeds : dev.seeds} seeds per scenario, 95% bootstrap CI)

${heldoutSection}

${errorSection}## Before and after

${beforeSections}

## The attempted token rule (rejected)

Trigram Dice misses short lines with one changed identifier. That is the S5 recall
gap. A token-level rule was tried as a second route to a fuzzy match: lines are split into
tokens at identifier, number, string and operator boundaries, and token similarity is
\`1 − (token edit distance / longer token count)\`. The rule also required at least 4
tokens per line, and for lines under 8 tokens a single substituted token. The same-file
and time rules were unchanged. It is recorded in \`bench/results.rejected-token-rule.json\`
(S1–S10 only; it predates the hard cases).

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
- **Hard cases are my construction.** The hard scenarios were written to probe known weak
  spots (moves, reformatting, rebased dates). Their share of the data says nothing about
  how often these cases occur in real repositories. Several truth rules are debatable and are
  flagged in the scenario text.
- **Small samples.** Each scenario has ${dev.seeds} seeds and 20 to 120 line files. The
  bootstrap intervals show seed-level variation; per-scenario intervals are wide.
- **The anchor is a design choice.** It makes pre-session human lines classifiable.
  Run \`node bench/run.js --sensitivity\` to see results without it (about twice the runtime).
- **One change was tried and rejected.** The token rule was designed after seeing S5
  fail on development seeds. The specified floor (0.75) failed the development gate. A
  floor of 0.85, chosen on development seeds, passed development and failed on the
  held-out split, which is the fair test. It was reverted.

## Reproduce

\`\`\`sh
npm run bench                 # development split
node bench/run.js --heldout   # held-out split
node bench/run.js --only S17,S22 --seeds 5     # quick look while tuning; writes nothing
node bench/run.js --save-before --src DIR      # regenerate the before numbers from a copy of older code
\`\`\`

Each full run rewrites its results file and this document. Runtime is about ${Math.ceil(dev.runtimeSeconds)} s per split on the machine that produced it (${dev.jobs || 1} worker threads).
`;
  const out = join(ROOT, 'docs', 'BENCHMARK.md');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, doc);
  return out;
}

async function runSplit(splitKey) {
  const split = SPLITS[splitKey];
  const t0 = Date.now();
  const perScenario = await runSuite({ noAnchor: false, offset: split.offset });
  const detailed = splitKey === 'dev'; // the held-out split keeps totals only
  const result = {
    split: splitKey,
    label: split.label,
    generated: new Date().toISOString(),
    seeds: SEEDS,
    seedFormula: `${split.offset} + 1000 * (scenario + 1) + k + 1, k = 0..${SEEDS - 1}`,
    ci: { level: 0.95, method: 'percentile bootstrap, resampling seeds with replacement within each scenario; S1-S10 and hard cases resampled separately', resamples: RESAMPLES, prngSeed: CI_SEED, prngSeedHard: CI_SEED + 1 },
    src: SRC_DIR === resolve(ROOT) ? 'working tree' : 'external copy (--src)',
    jobs: JOBS,
    ...summarizeSplit(perScenario, { detailed }),
  };
  if (WANT_SENSITIVITY) result.sensitivity = summarizeSensitivity(await runSuite({ noAnchor: true, offset: split.offset }));
  result.runtimeSeconds = Number(((Date.now() - t0) / 1000).toFixed(1));
  return result;
}

function printResult(result) {
  console.log(`\n## agentblame attribution benchmark (${result.label.toLowerCase()} split)\n`);
  console.log(consoleTable(result));
  console.log('');
  if (result.hardConfusion) {
    console.log('Hard cases pooled, truth → predicted (lines):');
    console.log(confusionTable(result.hardConfusion));
    console.log('');
  }
  if (result.errorGroups?.length) {
    console.log(`Largest error groups (${result.errorGroups.length} in all):`);
    console.log(groupList(result.errorGroups, 15));
    console.log('');
  }
}

async function main() {
  if (has('--docs')) {
    console.log(`Wrote ${writeDocs()}`);
    return;
  }
  if (has('--save-before')) {
    if (TUNING_RUN) throw new Error('--save-before needs the full run (no --only, no --seeds)');
    const dev = await runSplit('dev');
    const heldout = await runSplit('heldout');
    // Keep the saved before numbers small: totals and per-scenario rows, no error lists.
    const slim = (r) => { const { errorGroups, hardConfusion, ...rest } = r; return { ...rest, scenarios: r.scenarios.map(({ confusion, ...row }) => row) }; };
    const file = join(HERE, 'results.before.json');
    writeFileSync(file, JSON.stringify({ note: 'Numbers of the code before the change being measured. Regenerate: node bench/run.js --save-before --src <dir containing src/>', dev: slim(dev), heldout: slim(heldout) }, null, 2) + '\n');
    printResult(dev);
    if (has('--also-current')) {
      writeFileSync(join(HERE, SPLITS.dev.file), JSON.stringify(dev, null, 2) + '\n');
      writeFileSync(join(HERE, SPLITS.heldout.file), JSON.stringify(heldout, null, 2) + '\n');
      console.log(`Wrote ${writeDocs()}`);
    }
    console.log(`Wrote ${file}\nRuntime: ${dev.runtimeSeconds + heldout.runtimeSeconds} s`);
    return;
  }
  const result = await runSplit(SPLIT);
  printResult(result);
  if (TUNING_RUN) {
    console.log(`Tuning run (${ONLY ? `only ${[...ONLY].join(',')}` : 'all scenarios'}, ${SEEDS} seeds): no files written.`);
    console.log(`Total runtime: ${result.runtimeSeconds} s`);
    return;
  }
  const file = join(HERE, SPLITS[SPLIT].file);
  writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
  const docPath = writeDocs();
  console.log(`Wrote ${file} and ${docPath}`);
  console.log(`Total runtime: ${result.runtimeSeconds} s`);
}

await main();
