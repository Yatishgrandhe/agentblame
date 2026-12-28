import { attributeFile, safeRead, summarize } from '../attribute.js';
import { blameAsync, blameConcurrency, mapOrdered, trackedFiles } from '../git.js';
import { join } from 'node:path';
import { redact, truncate } from '../redact.js';
import { bold, dim, magenta, pad, pct, shortModel, yellow } from '../format.js';

const SKIP = /(^|\/)(node_modules|vendor|dist|build|\.next|coverage)\/|(\.lock|-lock\.json|\.min\.js|\.map|\.svg|\.png|\.jpg|\.jpeg|\.gif|\.ico|\.pdf|\.woff2?)$/i;

/**
 * `onFile(rel, res)` sees each file's attribution as it is computed, in file order, before the
 * next file's result is kept; the map command uses it so it does not attribute the files twice.
 * Blame runs ahead in git subprocesses (see mapOrdered); a file attributeFile would skip (missing,
 * binary, over 2 MB) is never blamed.
 */
export async function repoStats(ctx, paths = [], { onFile } = {}) {
  let files = trackedFiles(ctx.root).filter((f) => !SKIP.test(f));
  if (paths.length) files = files.filter((f) => paths.some((p) => p === '' || p === '.' || f === p || f.startsWith(p.replace(/\/$/, '') + '/')));
  // Include untracked files agents created but nobody committed yet.
  const seen = new Set(files);
  for (const rel of ctx.byPath.keys()) if (!seen.has(rel) && !SKIP.test(rel) && (!paths.length || paths.some((p) => rel.startsWith(p)))) files.push(rel);

  const total = { agent: 0, modified: 0, human: 0, unknown: 0, trivial: 0 };
  const perFile = [];
  const perPrompt = new Map();
  const perModel = new Map();
  const loaded = mapOrdered(files, async (rel) => {
    const text = safeRead(join(ctx.root, rel));
    return { rel, text, bl: text == null ? null : await blameAsync(ctx.root, rel) };
  }, { concurrency: blameConcurrency(), window: 16 });
  for await (const { rel, text, bl } of loaded) {
    if (text == null) continue;
    const res = attributeFile(ctx, rel, { content: text, blameLines: bl });
    if (!res) continue;
    const s = summarize(res);
    onFile?.(rel, res);
    for (const k of Object.keys(total)) total[k] += s[k];
    perFile.push({ file: rel, ...s });
    for (const r of res) {
      if (!r.event) continue;
      const key = `${r.event.sessionId}\u0000${r.event.prompt}`;
      const p = perPrompt.get(key) || { sessionId: r.event.sessionId, prompt: r.event.prompt, model: r.event.model, source: r.event.source, at: r.event.promptTs || r.event.ts, lines: 0, files: new Set() };
      p.lines++; p.files.add(rel); perPrompt.set(key, p);
      const m = shortModel(r.event.model) || r.event.source;
      perModel.set(m, (perModel.get(m) || 0) + 1);
    }
  }
  const attributable = total.agent + total.modified + total.human;
  return {
    total: { ...total, attributable, agentShare: attributable ? (total.agent + total.modified) / attributable : 0 },
    coverageStart: Number.isFinite(ctx.coverageStart) ? ctx.coverageStart : null,
    files: perFile,
    prompts: [...perPrompt.values()].sort((a, b) => b.lines - a.lines).map((p) => ({ ...p, files: [...p.files] })),
    models: [...perModel.entries()].sort((a, b) => b[1] - a[1]).map(([model, lines]) => ({ model, lines })),
  };
}

export async function cmdStats(ctx, paths, opts) {
  const st = await repoStats(ctx, paths);
  const top = opts.top || 5;
  if (opts.json) {
    const prompts = st.prompts.slice(0, opts.top || 20).map((p) => ({ ...p, prompt: opts.noPrompts ? undefined : truncate(redact(p.prompt), 300) }));
    console.log(JSON.stringify({ ...st, prompts }, null, 2));
    return;
  }
  const t = st.total;
  const bar = (share) => { const n = Math.round(share * 30); return magenta('█'.repeat(n)) + dim('░'.repeat(30 - n)); };
  console.log(`\n${bold(`${pct(t.agentShare)} of attributable lines were written by agents`)}  ${bar(t.agentShare)}`);
  console.log(dim(`  ${t.agent} agent · ${t.modified} agent-then-human-edited · ${t.human} human · ${t.unknown} before transcripts began · ${t.trivial} trivial (excluded)`));
  if (st.coverageStart) console.log(dim(`  transcript coverage starts ${new Date(st.coverageStart).toISOString().slice(0, 10)}; older lines count as unknown, not human`));

  if (st.prompts.length) {
    console.log(`\n${bold('Prompts that produced the most surviving code')}`);
    for (const p of st.prompts.slice(0, top)) {
      console.log(`  ${magenta(String(p.lines).padStart(6))} lines  ${pad(truncate(redact(p.prompt || '(no prompt)'), 70), 70)} ${dim(shortModel(p.model) || p.source)}`);
    }
  }
  const files = st.files.filter((f) => f.attributable > 0).sort((a, b) => (b.agent + b.modified) - (a.agent + a.modified));
  if (files.length) {
    console.log(`\n${bold('Most agent-written files')}`);
    for (const f of files.slice(0, top)) console.log(`  ${pad(f.file, 50)} ${bar(f.agentShare)} ${pct(f.agentShare).padStart(6)} ${dim(`of ${f.attributable}`)}`);
  }
  if (st.models.length) console.log(`\n${bold('By model')}  ${st.models.map((m) => `${m.model} ${yellow(m.lines)}`).join(dim(' · '))}`);
  console.log('');
}
