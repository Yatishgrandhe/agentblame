import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { repoStats } from './stats.js';
import { redact, truncate } from '../redact.js';
import { shortModel } from '../format.js';
import { HTML_TEMPLATE } from './map-template.js';

const KIND = { agent: 'a', modified: 'm', human: 'h', unknown: 'u', trivial: 't' };

export async function buildMapData(ctx, { noPrompts, maxFiles = 400 } = {}) {
  // Each file is attributed once, in repoStats. Only what the map needs is kept per file, so
  // the ranking can run on the totals and the per-line detail comes from this compact copy.
  const detail = new Map();
  const st = await repoStats(ctx, [], {
    onFile: (rel, res) => {
      detail.set(rel, { k: res.map((r) => KIND[r.kind]).join(''), evs: res.map((r) => r.event || null), t: res.map((r) => r.text) });
    },
  });
  const evIndex = new Map();
  const events = [];
  const files = [];
  const ranked = st.files.filter((f) => f.attributable > 0 || f.unknown > 0)
    .sort((a, b) => (b.agent + b.modified) - (a.agent + a.modified) || a.file.localeCompare(b.file))
    .slice(0, maxFiles);
  for (const f of ranked) {
    const d = detail.get(f.file);
    if (!d) continue;
    files.push({
      f: f.file, s: f.agentShare, n: f.attributable, a: f.agent, m: f.modified, h: f.human, u: f.unknown,
      k: d.k,
      e: d.evs.map((ev) => {
        if (!ev) return -1;
        if (!evIndex.has(ev.idx)) {
          evIndex.set(ev.idx, events.length);
          events.push({
            src: ev.source, model: shortModel(ev.model) || '', at: ev.ts, session: ev.sessionId || '',
            p: noPrompts ? '' : truncate(redact(ev.prompt || ''), 400),
          });
        }
        return evIndex.get(ev.idx);
      }),
      t: d.t,
    });
  }
  return {
    repo: basename(ctx.root), generated: new Date().toISOString(), total: st.total, coverageStart: st.coverageStart,
    prompts: st.prompts.slice(0, 10).map((p) => ({ lines: p.lines, files: p.files.length, model: shortModel(p.model) || p.source, p: noPrompts ? '' : truncate(redact(p.prompt || ''), 200) })),
    models: st.models, events, files,
  };
}

export async function cmdMap(ctx, opts) {
  const data = await buildMapData(ctx, opts);
  const out = opts.out || 'agentblame.html';
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  writeFileSync(out, HTML_TEMPLATE.replace('__DATA__', () => json));
  console.log(`Wrote ${out} — ${data.files.length} files, ${(data.total.agentShare * 100).toFixed(1)}% agent-written. Open it in a browser.`);
  if (!opts.noPrompts) console.log('\x1b[2mPrompts are redacted for secrets but included. Use --no-prompts before sharing publicly.\x1b[0m');
}
