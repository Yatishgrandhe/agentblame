import { git } from '../git.js';
import { hash, isTrivial, normalizeLine } from '../normalize.js';
import { redact, truncate } from '../redact.js';
import { dim } from '../format.js';

const SLACK_MS = 5 * 60 * 1000;

/** Added lines per file for one commit. */
export function commitAdditions(root, sha) {
  const diff = git(root, ['show', '--format=', '--unified=0', '--no-color', '--no-renames', sha]);
  const files = new Map();
  let cur = null;
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) { cur = l === '+++ /dev/null' ? null : l.replace(/^\+\+\+ b\//, ''); if (cur && !files.has(cur)) files.set(cur, []); continue; }
    if (l.startsWith('--- ')) continue;
    if (cur && l.startsWith('+')) files.get(cur).push(l.slice(1));
  }
  return files;
}

/**
 * Build the note payload for one commit: which agent edits produced which added lines.
 * Prompt text is left out unless `prompts` is true. Notes are pushed with the repo,
 * so prompts are opt-in.
 */
export function noteForCommit(ctx, sha, { prompts = false } = {}) {
  const [ct, at] = git(ctx.root, ['show', '-s', '--format=%ct%n%at', sha]).trim().split('\n').map((x) => Number(x) * 1000);
  const commitTime = Math.max(ct, at);
  const groups = new Map();
  for (const [file, lines] of commitAdditions(ctx.root, sha)) {
    for (const line of lines) {
      if (isTrivial(line)) continue;
      const h = hash(normalizeLine(line));
      const cands = (ctx.byHash.get(h) || []).filter((e) => e.ev.rel === file && !e.ev.fromNote && e.ev.ts <= commitTime + SLACK_MS);
      if (!cands.length) continue;
      const pick = cands.reduce((a, b) => (b.ev.ts > a.ev.ts ? b : a));
      const ev = pick.ev;
      const key = `${ev.idx}`;
      if (!groups.has(key)) {
        groups.set(key, {
          source: ev.source, sessionId: ev.sessionId, model: ev.model, ts: ev.ts, file,
          ...(prompts ? { prompt: truncate(redact(ev.prompt), 400) } : {}), lines: [],
        });
      }
      groups.get(key).lines.push(h);
    }
  }
  return groups.size ? { v: 1, tool: 'agentblame', entries: [...groups.values()] } : null;
}

export function cmdNotes(ctx, range, opts) {
  const args = ['rev-list', range || 'HEAD'];
  if (!range && Number.isFinite(ctx.coverageStart)) args.push(`--since=${Math.floor((ctx.coverageStart - 86400000) / 1000)}`);
  let shas = [];
  try { shas = git(ctx.root, args).split('\n').filter(Boolean); } catch (e) { console.error(`agentblame: bad range ${range}`); process.exit(1); }
  let written = 0, lines = 0;
  for (const sha of shas) {
    const note = noteForCommit(ctx, sha, { prompts: !!opts.prompts });
    if (!note) continue;
    written++;
    lines += note.entries.reduce((n, e) => n + e.lines.length, 0);
    if (opts.dryRun) { console.log(`${sha.slice(0, 10)}  ${note.entries.length} agent edit(s), ${note.entries.reduce((n, e) => n + e.lines.length, 0)} lines`); continue; }
    git(ctx.root, ['notes', '--ref=agentblame', 'add', '-f', '-m', JSON.stringify(note), sha]);
  }
  console.log(`${opts.dryRun ? 'Would annotate' : 'Annotated'} ${written} of ${shas.length} commits (${lines} agent-written lines).`);
  if (!opts.dryRun && written) console.log(dim('Share them:  git push origin refs/notes/agentblame\nFetch them:  git fetch origin refs/notes/agentblame:refs/notes/agentblame'));
}
