import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { attributeFile } from '../attribute.js';
import { repoStats } from './stats.js';
import { redact, truncate } from '../redact.js';
import { shortModel } from '../format.js';
import { HTML_TEMPLATE } from './map-template.js';

const KIND = { agent: 'a', modified: 'm', human: 'h', unknown: 'u', trivial: 't' };

export function buildMapData(ctx, { noPrompts, maxFiles = 400 } = {}) {
  const st = repoStats(ctx);
  const evIndex = new Map();
  const events = [];
  const files = [];
  const ranked = st.files.filter((f) => f.attributable > 0 || f.unknown > 0)
    .sort((a, b) => (b.agent + b.modified) - (a.agent + a.modified) || a.file.localeCompare(b.file))
    .slice(0, maxFiles);
  for (const f of ranked) {
    const res = attributeFile(ctx, f.file);
    if (!res) continue;
    files.push({
      f: f.file, s: f.agentShare, n: f.attributable, a: f.agent, m: f.modified, h: f.human, u: f.unknown,
      k: res.map((r) => KIND[r.kind]).join(''),
      e: res.map((r) => {
        if (!r.event) return -1;
        if (!evIndex.has(r.event.idx)) {
          evIndex.set(r.event.idx, events.length);
          events.push({
            src: r.event.source, model: shortModel(r.event.model) || '', at: r.event.ts, session: r.event.sessionId || '',
            p: noPrompts ? '' : truncate(redact(r.event.prompt || ''), 400),
          });
        }
        return evIndex.get(r.event.idx);
      }),
      t: res.map((r) => r.text),
    });
  }
  return {
    repo: basename(ctx.root), generated: new Date().toISOString(), total: st.total, coverageStart: st.coverageStart,
    prompts: st.prompts.slice(0, 10).map((p) => ({ lines: p.lines, files: p.files.length, model: shortModel(p.model) || p.source, p: noPrompts ? '' : truncate(redact(p.prompt || ''), 200) })),
    models: st.models, events, files,
  };
}

export function cmdMap(ctx, opts) {
  const data = buildMapData(ctx, opts);
  const out = opts.out || 'agentblame.html';
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  writeFileSync(out, HTML_TEMPLATE.replace('__DATA__', () => json));
  console.log(`Wrote ${out} — ${data.files.length} files, ${(data.total.agentShare * 100).toFixed(1)}% agent-written. Open it in a browser.`);
  if (!opts.noPrompts) console.log('\x1b[2mPrompts are redacted for secrets but included. Use --no-prompts before sharing publicly.\x1b[0m');
}
