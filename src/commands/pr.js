import { git } from '../git.js';
import { hash, isTrivial, normalizeLine } from '../normalize.js';
import { redact, truncate } from '../redact.js';
import { bold, dim, magenta, pad, pct, shortModel } from '../format.js';

// Same slack as notes.js (noteForCommit) and attribute.js. Duplicated here
// because neither module exports it and notes behaviour must not change.
const SLACK_MS = 5 * 60 * 1000;
const PROMPT_KEEP = 300;   // chars kept per prompt in the report (JSON, all views)
const PROMPT_SHOW = 120;   // chars shown per prompt in terminal and markdown
const TERM_PROMPTS = 5;
const MD_PROMPTS = 3;
const MD_ROWS = 50;

/** "base", "base..head" or "base...head" -> { base, head }. Head defaults to HEAD. */
export function parseRange(spec) {
  const s = String(spec ?? '').trim();
  const i = s.indexOf('..');
  if (i < 0) return { base: s, head: 'HEAD' };
  return { base: s.slice(0, i), head: s.slice(i + 2).replace(/^\./, '') || 'HEAD' };
}

function resolveCommit(root, rev) {
  if (!rev || rev.startsWith('-')) throw new Error(`bad revision: ${rev || '(empty)'}`);
  try { return git(root, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim(); }
  catch { throw new Error(`unknown revision: ${rev}`); }
}

function commitTimeMs(root, sha) {
  const [ct, at] = git(root, ['show', '-s', '--format=%ct%n%at', sha]).trim().split('\n').map((x) => Number(x) * 1000);
  return Math.max(ct, at);
}

function unquote(p) {
  if (!p.startsWith('"')) return p;
  return p.slice(1, -1).replace(/\\(.)/g, (_, c) => (c === 't' ? '\t' : c === 'n' ? '\n' : c));
}

/**
 * Lines the range adds, per repo-relative file. `line` is the line number in
 * head, taken from the hunk headers (--unified=0 keeps them exact).
 */
export function addedLines(root, baseSha, headSha) {
  const diff = git(root, ['-c', 'core.quotepath=off', 'diff', '--unified=0', '--no-color', '--no-renames', '--no-ext-diff', `${baseSha}...${headSha}`, '--']);
  const files = new Map();
  let file = null, inHunk = false, lineNo = 0;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) { file = null; inHunk = false; continue; }
    const hunk = l.match(/^@@ -\S+ \+(\d+)(?:,\d+)? @@/);
    if (hunk) { inHunk = true; lineNo = Number(hunk[1]); continue; }
    if (!inHunk) {
      if (l.startsWith('+++ ')) {
        const p = l.slice(4).replace(/\t$/, '');
        file = p === '/dev/null' ? null : unquote(p).replace(/^b\//, '');
        if (file && !files.has(file)) files.set(file, []);
      }
      continue;
    }
    if (l.startsWith('+') && file) { files.get(file).push({ line: lineNo, text: l.slice(1) }); lineNo++; }
  }
  return files;
}

/**
 * Commit time of every line of `file` at `rev`, indexed by line - 1. Same
 * flags as git.js blame (-w -M -C), but against a revision, not the worktree.
 */
function blameTimes(root, rev, file) {
  let out;
  try { out = git(root, ['blame', '--line-porcelain', '-w', '-M', '-C', rev, '--', file]); }
  catch { return null; }
  const times = [];
  let cur = null;
  for (const l of out.split('\n')) {
    if (l.startsWith('\t')) { times.push(cur ? Math.max(cur.a, cur.c) : null); cur = null; continue; }
    if (/^[0-9a-f]{40} \d+ \d+/.test(l)) { cur = { a: 0, c: 0 }; continue; }
    if (!cur) continue;
    if (l.startsWith('author-time ')) cur.a = Number(l.slice(12)) * 1000;
    else if (l.startsWith('committer-time ')) cur.c = Number(l.slice(15)) * 1000;
  }
  return times;
}

/**
 * Attribute every non-trivial line the range adds.
 *   agent    – an event (transcript or git note) with the same normalized
 *              hash, the same file, and ts <= commit time + slack. Same rule
 *              as noteForCommit, except notes-derived events are allowed.
 *   human    – no match, and the commit is not older than the earliest
 *              transcript or note (the rule `agentblame <file>` uses).
 *   unknown  – no match, and the commit predates our coverage.
 */
export function prReport(ctx, spec, { noPrompts = false } = {}) {
  const { base, head } = parseRange(spec);
  const baseSha = resolveCommit(ctx.root, base);
  const headSha = resolveCommit(ctx.root, head);
  const headTime = commitTimeMs(ctx.root, headSha);
  const added = addedLines(ctx.root, baseSha, headSha);

  const totals = { agent: 0, human: 0, unknown: 0, trivial: 0 };
  const files = [];
  const prompts = new Map();

  for (const [file, entries] of added) {
    const times = blameTimes(ctx.root, headSha, file);
    const row = { file, added: 0, agent: 0, human: 0, unknown: 0, trivial: 0 };
    for (const { line, text } of entries) {
      if (isTrivial(text)) { row.trivial++; continue; }
      const t = times?.[line - 1] || headTime;
      const cands = (ctx.byHash.get(hash(normalizeLine(text))) || [])
        .filter((e) => e.ev.rel === file && e.ev.ts <= t + SLACK_MS);
      if (cands.length) {
        const ev = cands.reduce((a, b) => (b.ev.ts > a.ev.ts ? b : a)).ev;
        row.agent++;
        const key = `${ev.sessionId}\u0000${ev.prompt}`;
        const p = prompts.get(key) || {
          sessionId: ev.sessionId, source: ev.source, model: ev.model,
          ...(noPrompts ? {} : { prompt: truncate(redact(ev.prompt), PROMPT_KEEP) }),
          lines: 0, files: new Set(),
        };
        p.lines++; p.files.add(file);
        prompts.set(key, p);
      } else if (t >= ctx.coverageStart - SLACK_MS) {
        row.human++;
      } else {
        row.unknown++;
      }
    }
    row.added = row.agent + row.human + row.unknown;
    for (const k of Object.keys(totals)) totals[k] += row[k];
    files.push(row);
  }

  files.sort((a, b) => b.added - a.added || a.file.localeCompare(b.file));
  const counted = totals.agent + totals.human + totals.unknown;
  return {
    range: { spec, base, head, baseSha, headSha },
    lines: { added: counted, agent: totals.agent, human: totals.human, unknown: totals.unknown, trivial: totals.trivial },
    agentShare: counted ? totals.agent / counted : 0,
    knownShare: counted ? (totals.agent + totals.human) / counted : null,
    coverageStart: Number.isFinite(ctx.coverageStart) ? ctx.coverageStart : null,
    files: files.map((f) => ({ ...f, agentShare: f.added ? f.agent / f.added : 0 })),
    ...(noPrompts ? {} : {
      prompts: [...prompts.values()]
        .sort((a, b) => b.lines - a.lines)
        .slice(0, 20)
        .map((p) => ({ ...p, files: [...p.files] })),
    }),
  };
}

/** Check for --fail-under-attributed: known provenance (agent or human) must reach `threshold` percent. */
export function failUnderCheck(report, threshold) {
  const { added, agent, human } = report.lines;
  if (!added) return { ok: true, share: null, threshold };
  const share = ((agent + human) * 100) / added;
  return { ok: share >= threshold, share, threshold };
}

const bar = (share) => {
  const n = Math.round(share * 30);
  return magenta('█'.repeat(n)) + dim('░'.repeat(30 - n));
};

export function renderTerminal(r, { noPrompts } = {}) {
  const { lines } = r;
  const out = [`\n${bold(`agentblame pr ${r.range.base}..${r.range.head}`)}  ${dim(`${r.range.baseSha.slice(0, 8)}..${r.range.headSha.slice(0, 8)}`)}`];
  if (!lines.added) {
    out.push(dim('  no attributable lines were added in this range'), '');
    return out.join('\n');
  }
  out.push(`\n${bold(`${pct(r.agentShare)} of ${lines.added} added lines were written by agents`)}  ${bar(r.agentShare)}`);
  out.push(dim(`  ${lines.agent} agent · ${lines.human} human · ${lines.unknown} unknown · ${lines.trivial} trivial (excluded)`));
  out.push(dim(`  known provenance (agent or human): ${pct(r.knownShare)}`));
  if (r.coverageStart) out.push(dim(`  coverage starts ${new Date(r.coverageStart).toISOString().slice(0, 10)}; older lines are unknown, not human`));

  const rows = r.files.filter((f) => f.added > 0);
  if (rows.length) {
    const w = Math.min(50, Math.max(...rows.map((f) => f.file.length)));
    out.push(`\n${bold('Per file')}`);
    out.push(dim(`  ${pad('file', w)} ${'added'.padStart(6)} ${'agent'.padStart(6)} ${'human/unknown'.padStart(14)} ${'% agent'.padStart(8)}`));
    for (const f of rows.slice(0, MD_ROWS)) {
      out.push(`  ${pad(f.file.slice(-w), w)} ${String(f.added).padStart(6)} ${String(f.agent).padStart(6)} ${String(f.human + f.unknown).padStart(14)} ${pct(f.agentShare).padStart(8)}`);
    }
  }
  if (!noPrompts && r.prompts?.length) {
    out.push(`\n${bold('Top prompts')}`);
    for (const p of r.prompts.slice(0, TERM_PROMPTS)) {
      const text = truncate(p.prompt || '(no prompt captured)', PROMPT_SHOW);
      out.push(`  ${magenta(String(p.lines).padStart(6))} lines  ${text}  ${dim(shortModel(p.model) || p.source)}`);
    }
  }
  out.push('');
  return out.join('\n');
}

/** Escape text for a GitHub-flavoured markdown table cell or list item. */
const mdEsc = (s) => String(s ?? '').replace(/[\\`*_[\]<>|#~&]/g, '\\$&');

/**
 * Prompt text is user-written, so an @mention in it must not notify anyone
 * when the markdown is posted. A zero-width space after the @ stops GitHub
 * from linking it. Applied to prompt text only.
 */
export const neutralizeMentions = (s) => String(s ?? '').replace(/@(?=\w)/g, '@​');

export function renderMarkdown(r, { noPrompts } = {}) {
  const { lines } = r;
  const out = ['## agentblame report', ''];
  if (!lines.added) {
    out.push(`No attributable lines were added in ${mdEsc(r.range.base)}..${mdEsc(r.range.head)}.`, '');
  } else {
    const trivialNote = lines.trivial === 1 ? '1 trivial line is' : `${lines.trivial} trivial lines are`;
    out.push(`**${pct(r.agentShare)} of ${lines.added} added lines were written by agents.** ${lines.agent} agent, ${lines.human + lines.unknown} human or unknown. ${trivialNote} not counted.`, '');
    const rows = r.files.filter((f) => f.added > 0);
    out.push('| file | added | agent | human-or-unknown | % agent |', '|---|---:|---:|---:|---:|');
    for (const f of rows.slice(0, MD_ROWS)) {
      out.push(`| ${mdEsc(f.file)} | ${f.added} | ${f.agent} | ${f.human + f.unknown} | ${pct(f.agentShare)} |`);
    }
    out.push(`| **Total** | ${lines.added} | ${lines.agent} | ${lines.human + lines.unknown} | ${pct(r.agentShare)} |`);
    if (rows.length > MD_ROWS) out.push('', `_${rows.length - MD_ROWS} more files not shown._`);
    out.push('');

    if (!noPrompts && r.prompts?.length) {
      out.push('### Top prompts', '');
      for (const p of r.prompts.slice(0, MD_PROMPTS)) {
        const text = mdEsc(neutralizeMentions(truncate(p.prompt || '(no prompt captured)', PROMPT_SHOW)));
        out.push(`- **${p.lines} ${p.lines === 1 ? 'line' : 'lines'}** · ${mdEsc(shortModel(p.model) || p.source)} · ${text}`);
      }
      out.push('');
    }
  }
  out.push('---', '');
  out.push('_agentblame counts the non-trivial lines this pull request adds. A line is **agent** when an agentblame git note or a local transcript matches its text and the edit came no later than the commit that added it. A line is **human** when nothing matches it and its commit is newer than the earliest note or transcript. Lines without a note or transcript show as **unknown**: agentblame has no record either way, so unknown is not the same as human. This measures how much provenance is recorded. It does not judge code quality._');
  return out.join('\n');
}

export function cmdPr(ctx, spec, opts = {}) {
  let report;
  try { report = prReport(ctx, spec, { noPrompts: !!opts.noPrompts }); }
  catch (e) { console.error(`agentblame: ${e.message}`); process.exitCode = 1; return; }

  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else if (opts.markdown) console.log(renderMarkdown(report, opts));
  else console.log(renderTerminal(report, opts));

  if (opts.failUnder != null) {
    const g = failUnderCheck(report, opts.failUnder);
    if (!g.ok) {
      console.error(`agentblame: ${g.share.toFixed(1)}% of ${report.lines.added} added lines have known provenance, below the required ${opts.failUnder}%. This checks provenance coverage, not code quality.`);
      process.exitCode = 1;
    }
  }
}
