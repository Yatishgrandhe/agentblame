// One benchmark job: build one scenario repo for one seed, run attribution on
// it with the chosen src/ tree, and return counts plus error details.
// Also the entry point of the worker threads bench/run.js starts.

import { join } from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import { mulberry32 } from './gen.js';
import { BenchRepo } from './repo.js';
import { SCENARIOS } from './scenarios.js';
import { HARD_SCENARIOS } from './hard.js';

export const ALL_SCENARIOS = [...SCENARIOS, ...HARD_SCENARIOS];
export const LEGACY_COUNT = SCENARIOS.length;

const AI_KINDS = new Set(['agent', 'modified']);
const KINDS = ['agent', 'modified', 'human', 'unknown', 'trivial'];
const EXAMPLES_PER_SEED = 3;

export const newAcc = () => ({ lines: 0, tp: 0, fp: 0, fn: 0, kindOk: 0, humanLines: 0, unknown: 0, predTrivial: 0, sessChecked: 0, sessWrong: 0 });

const apis = new Map();
function loadApi(srcDir) {
  if (!apis.has(srcDir)) apis.set(srcDir, import(pathToFileURL(join(srcDir, 'src', 'attribute.js')).href));
  return apis.get(srcDir);
}

/**
 * Score one repo: every scored file, every non-trivial truth line. Returns
 * the counters (acc) and a detail object: a truth x predicted confusion table
 * and the error groups keyed by (truth, predicted, match type, tag).
 */
function scoreRepo(repo, api, acc) {
  const ctx = api.loadContext(repo.root, { claudeDir: repo.claudeDir, codex: false, opencode: false, notes: false, cache: false });
  if (!ctx.events.length) throw new Error('no transcript events were discovered');
  const detail = { confusion: {}, groups: {}, truthByTag: {} };
  const group = (key, fields, example) => {
    const g = (detail.groups[key] ||= { ...fields, lines: 0, examples: [] });
    g.lines++;
    if (g.examples.length < EXAMPLES_PER_SEED) g.examples.push(example);
  };
  for (const [rel, f] of repo.files) {
    if (!f.scored) continue;
    const res = api.attributeFile(ctx, rel);
    if (!res || res.length !== f.lines.length) throw new Error(`line count mismatch in ${rel}`);
    f.lines.forEach((truth, i) => {
      if (truth.label === 'trivial') return;
      const r = res[i];
      const pred = r.kind;
      const tag = truth.tag || '-';
      const match = r.match || '-';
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
      const row = (detail.confusion[truth.label] ||= {});
      row[pred] = (row[pred] || 0) + 1;
      const tk = `${truth.label}\u0000${tag}`;
      detail.truthByTag[tk] = (detail.truthByTag[tk] || 0) + 1;
      const example = { text: truth.text.trim(), ...(r.original ? { original: r.original.trim() } : {}) };
      if (pred !== truth.label) {
        group(`${truth.label}\u0000${pred}\u0000${match}\u0000${tag}`, { truth: truth.label, predicted: pred, match, tag }, example);
      }
      if (tPos && pPos && truth.session && r.event) {
        acc.sessChecked++;
        if (r.event.sessionId !== truth.session) {
          acc.sessWrong++;
          if (pred === truth.label) {
            group(`${truth.label}\u0000${pred} (wrong session)\u0000${match}\u0000${tag}`, { truth: truth.label, predicted: `${pred} (wrong session)`, match, tag }, example);
          }
        }
      }
    });
  }
  return detail;
}

/** Run one (scenario, seed) job. `si` indexes ALL_SCENARIOS; the seed formula is applied by the caller. */
export async function runJob({ si, seed, noAnchor, srcDir }) {
  const api = await loadApi(srcDir);
  const sc = ALL_SCENARIOS[si];
  const acc = newAcc();
  const repo = new BenchRepo({ noAnchor });
  try {
    const rng = mulberry32(seed);
    repo.anchor(mulberry32(seed + 500_000));
    sc.run(repo, rng);
    if (!repo.isClean()) throw new Error(`${sc.id} seed ${seed}: working tree not clean after commits`);
    repo.verify();
    return { acc, detail: scoreRepo(repo, api, acc) };
  } catch (e) {
    e.message = `${sc.id} seed ${seed}: ${e.message}`;
    throw e;
  } finally {
    repo.cleanup();
  }
}

export { KINDS };

if (!isMainThread && workerData?.benchWorker) {
  parentPort.on('message', async (job) => {
    try {
      parentPort.postMessage({ id: job.id, ok: true, result: await runJob(job) });
    } catch (e) {
      parentPort.postMessage({ id: job.id, ok: false, error: e.message });
    }
  });
}
