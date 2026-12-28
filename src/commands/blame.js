import { attributeFile } from '../attribute.js';
import { redact, truncate } from '../redact.js';
import { bold, cyan, date, dim, gray, magenta, pad, shortModel, who, yellow } from '../format.js';

export function serialize(r, { noPrompts } = {}) {
  const o = { line: r.line, kind: r.kind, text: r.text };
  if (r.match) { o.match = r.match; o.confidence = r.confidence; }
  if (r.similarity) o.similarity = r.similarity;
  if (r.event) {
    o.agent = {
      source: r.event.source, model: r.event.model, sessionId: r.event.sessionId, at: new Date(r.event.ts).toISOString(),
      tool: r.event.tool, subagent: !!r.event.subagent,
      ...(noPrompts ? {} : { prompt: truncate(redact(r.event.prompt), 500) }),
    };
  }
  if (r.blame && !r.blame.uncommitted) o.commit = r.blame.commit;
  return o;
}

export function cmdBlame(ctx, rel, target, opts) {
  const res = attributeFile(ctx, rel);
  if (!res) { console.error(`agentblame: cannot read ${rel}`); process.exit(1); }
  const from = target.start || 1;
  const to = target.end || res.length;
  const slice = res.slice(from - 1, to);

  if (opts.json) { console.log(JSON.stringify({ file: rel, lines: slice.map((r) => serialize(r, opts)) }, null, 2)); return; }

  const w = String(to).length;
  let lastKey = null;
  for (const r of slice) {
    const key = r.event ? `${r.event.idx}` : r.kind;
    const label = pad(who(r), 18);
    const tag = r.kind === 'agent' ? magenta(label) : r.kind === 'modified' ? yellow(label) : r.kind === 'human' ? cyan(label) : gray(label);
    let note = '';
    if (r.event && key !== lastKey) note = truncate(redact(r.event.prompt || ''), 38);
    else if (r.event) note = '〃';
    else if (r.blame && !r.blame.uncommitted && r.kind !== 'trivial') note = `${r.blame.commit.slice(0, 8)} ${date(r.blame.authorTime)}`;
    lastKey = key;
    console.log(`${dim(String(r.line).padStart(w))} ${tag} ${dim(pad(note, 40))} │ ${r.text}`);
  }
}

const RESUME = { claude: 'claude --resume', codex: 'codex resume', opencode: 'opencode --session' };

export function cmdWhy(ctx, rel, line, opts) {
  const res = attributeFile(ctx, rel);
  const r = res?.[line - 1];
  if (!r) { console.error(`agentblame: no line ${line} in ${rel}`); process.exit(1); }
  if (opts.json) { console.log(JSON.stringify(serialize(r, opts), null, 2)); return; }
  console.log(`${bold(`${rel}:${line}`)}  ${dim(r.text.trim())}\n`);
  if (!r.event) {
    const msg = {
      human: 'Written by a human (no agent edit in your transcripts produced this line).',
      unknown: 'Predates the transcripts on this machine — origin unknown.',
      trivial: 'Trivial line (braces, blank, keywords) — not attributed.',
    }[r.kind];
    console.log(msg);
    if (r.blame && !r.blame.uncommitted) console.log(dim(`commit ${r.blame.commit.slice(0, 12)} by ${r.blame.author} on ${date(r.blame.authorTime)}`));
    return;
  }
  const e = r.event;
  const kind = r.kind === 'agent'
    ? `Written by an agent (${r.match} match, ${r.confidence} confidence)`
    : `Written by an agent, then edited by a human (${Math.round(r.similarity * 100)}% similar to the agent's version)`;
  console.log(kind);
  console.log(`  agent     ${e.source}${e.subagent ? ' (subagent)' : ''} · ${shortModel(e.model) || 'unknown model'} · ${e.tool}`);
  console.log(`  when      ${new Date(e.ts).toLocaleString()}`);
  console.log(`  session   ${e.sessionId || '—'}`);
  if (e.fromNote) console.log(`  from      git note on ${e.fromNote.slice(0, 12)}`);
  else console.log(`  transcript ${dim(e.transcript)}`);
  if (e.userModified) console.log(`  note      ${yellow('you modified this edit when approving it')}`);
  if (e.agentTask && e.agentTask !== e.prompt) console.log(`  task      ${truncate(redact(e.agentTask), 160)}`);
  console.log(`\n${bold('Prompt')}\n${indent(redact(e.prompt) || dim('(no prompt captured)'))}\n`);
  const resume = RESUME[e.source];
  if (resume && e.sessionId && !e.fromNote) console.log(dim(`Resume it:  ${resume} ${e.sessionId}`));
  if (r.kind === 'modified' && r.original != null) console.log(dim(`Agent's original:  ${r.original.trim()}`));
}

function indent(s) { return String(s).split('\n').slice(0, 30).map((l) => `  ${l}`).join('\n'); }
