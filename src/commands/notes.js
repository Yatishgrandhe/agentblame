import { git } from '../git.js';
import { hash, isTrivial, normalizeLine } from '../normalize.js';
import { redact, truncate } from '../redact.js';
import { dim } from '../format.js';

const SLACK_MS = 5 * 60 * 1000;
// Commits per `git log --stdin` process. Reads were two processes per commit before.
const BATCH = 400;
// Every reader uses these flags so a batched and a single-commit read give the same lines.
// --no-ext-diff and --no-textconv keep the output raw diff text, which is what the lines are matched against.
// --src/--dst-prefix override diff.noprefix and diff.mnemonicPrefix, which would break header parsing.
const DIFF_FLAGS = ['--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-show-signature',
  '--unified=0', '--cc', '--src-prefix=a/', '--dst-prefix=b/'];

/**
 * Parse `git show` / `git log -p` output (unified=0, --cc) into added lines per file.
 *
 * Hunks are walked by their header counts, not by line prefix: an added line whose text
 * starts with "++ " is written as "+++ ", so a prefix test would read it as a file header.
 * Combined (merge) hunks have one prefix column per parent; a line is added by the merge
 * only when every column is '+', and its text starts after all of them.
 */
export function parseAdditions(diff) {
  const files = new Map();
  let cur = null;
  let parents = 0; // > 0 while inside a combined hunk: its number of parent columns
  let oldLeft = 0, newLeft = 0; // lines a plain hunk still owes, from its header counts
  for (const l of diff.split('\n')) {
    if (parents) {
      if (!l.startsWith('diff ') && !l.startsWith('@@')) {
        if (cur && l.slice(0, parents) === '+'.repeat(parents)) files.get(cur).push(l.slice(parents));
        continue;
      }
      parents = 0;
    }
    if (oldLeft > 0 || newLeft > 0) {
      if (l[0] === '-' && oldLeft > 0) { oldLeft--; continue; }
      if (l[0] === '+' && newLeft > 0) { newLeft--; if (cur) files.get(cur).push(l.slice(1)); continue; }
      if (l[0] === '\\') continue; // "\ No newline at end of file"
      oldLeft = newLeft = 0; // counts ran out early: from here on this line is a header
    }
    if (l.startsWith('@@')) {
      const m = l.match(/^(@@+) (.*?) @@+/);
      if (!m) continue;
      const tokens = m[2].split(' ');
      if (m[1].length > 2) { parents = tokens.filter((t) => t[0] === '-').length; continue; }
      oldLeft = rangeCount(tokens[0]);
      newLeft = rangeCount(tokens[1]);
      continue;
    }
    if (l.startsWith('diff ')) { cur = null; continue; }
    if (l.startsWith('+++ ')) {
      cur = newPath(l.slice(4));
      if (cur && !files.has(cur)) files.set(cur, []);
    }
  }
  return files;
}

// "-12,3" -> 3, "+7" -> 1 (git omits the count when it is 1)
function rangeCount(token) {
  const m = token.match(/,(\d+)$/);
  return m ? Number(m[1]) : 1;
}

// `+++` path: git appends a TAB when the name contains a space, and C-quotes names with
// tabs, quotes, backslashes or control characters. We pass --dst-prefix=b/, so strip "b/".
function newPath(rest) {
  if (rest === '/dev/null') return null;
  let p = rest.endsWith('\t') ? rest.slice(0, -1) : rest;
  if (p.startsWith('"')) p = unquoteC(p);
  return p.startsWith('b/') ? p.slice(2) : p;
}

const ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

// Git's C-style quoting. Octal escapes are bytes, so decode the whole thing as UTF-8 at the end.
function unquoteC(s) {
  const bytes = [];
  for (let i = 1; i < s.length - 1; i++) {
    const c = s[i];
    if (c !== '\\') { bytes.push(...Buffer.from(c, 'utf8')); continue; }
    const n = s[++i];
    if (n in ESCAPES) bytes.push(ESCAPES[n]);
    else if (n >= '0' && n <= '7') { bytes.push(parseInt(s.slice(i, i + 3), 8)); i += 2; }
    else bytes.push(...Buffer.from(n, 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Added lines per file for one commit. */
export function commitAdditions(root, sha) {
  return parseAdditions(git(root, ['-c', 'core.quotePath=false', 'show', '--format=', ...DIFF_FLAGS, sha]));
}

/**
 * Commit time and added lines for many commits, from one `git log --no-walk --stdin` process.
 * `--root` shows the first commit's diff even if log.showRoot is off. Callers pass at most BATCH shas.
 * Returns Map<sha, { commitTime, additions }>.
 */
export function commitInfoBatch(root, shas) {
  const info = new Map();
  if (!shas.length) return info;
  const out = git(root, ['-c', 'core.quotePath=false', 'log', '--no-walk=unsorted', '--stdin', '--root', '-p',
    '--format=%x01%H %ct %at', ...DIFF_FLAGS], { input: shas.join('\n') + '\n', stdio: ['pipe', 'pipe', 'pipe'] });
  // Commit headers start with \x01 at the beginning of a line. A diff line always starts with
  // +, -, space or \, so this split cannot land inside a diff.
  for (const blk of ('\n' + out).split('\n\x01').slice(1)) {
    const nl = blk.indexOf('\n');
    const [sha, ct, at] = (nl < 0 ? blk : blk.slice(0, nl)).split(' ');
    info.set(sha, { commitTime: Math.max(Number(ct), Number(at)) * 1000, additions: parseAdditions(nl < 0 ? '' : blk.slice(nl + 1)) });
  }
  return info;
}

/**
 * Build the note payload for one commit from its commit time and added lines.
 * Prompt text is left out unless `prompts` is true. Notes are pushed with the repo,
 * so prompts are opt-in.
 */
export function noteFromInfo(ctx, { commitTime, additions }, { prompts = false } = {}) {
  const groups = new Map();
  for (const [file, lines] of additions) {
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

/**
 * Build the note payload for one commit: which agent edits produced which added lines.
 * Prompt text is left out unless `prompts` is true. Notes are pushed with the repo,
 * so prompts are opt-in.
 */
export function noteForCommit(ctx, sha, { prompts = false } = {}) {
  const info = [...commitInfoBatch(ctx.root, [sha]).values()][0];
  if (!info) throw new Error(`agentblame: no commit ${sha}`);
  return noteFromInfo(ctx, info, { prompts });
}

export function cmdNotes(ctx, range, opts) {
  const args = ['rev-list', range || 'HEAD'];
  if (!range && Number.isFinite(ctx.coverageStart)) args.push(`--since=${Math.floor((ctx.coverageStart - 86400000) / 1000)}`);
  let shas = [];
  try { shas = git(ctx.root, args).split('\n').filter(Boolean); } catch (e) { console.error(`agentblame: bad range ${range}`); process.exit(1); }
  let written = 0, lines = 0;
  // Notes are still written one `git notes add` at a time, as before: a bulk write would change
  // how the notes ref's history is built, and that ref is pushed. Only the reads are batched.
  for (let i = 0; i < shas.length; i += BATCH) {
    const part = shas.slice(i, i + BATCH);
    const infos = commitInfoBatch(ctx.root, part);
    for (const sha of part) {
      const info = infos.get(sha) || [...commitInfoBatch(ctx.root, [sha]).values()][0];
      if (!info) throw new Error(`agentblame: no commit ${sha}`);
      const note = noteFromInfo(ctx, info, { prompts: !!opts.prompts });
      if (!note) continue;
      written++;
      lines += note.entries.reduce((n, e) => n + e.lines.length, 0);
      if (opts.dryRun) { console.log(`${sha.slice(0, 10)}  ${note.entries.length} agent edit(s), ${note.entries.reduce((n, e) => n + e.lines.length, 0)} lines`); continue; }
      git(ctx.root, ['notes', '--ref=agentblame', 'add', '-f', '-m', JSON.stringify(note), sha]);
    }
  }
  console.log(`${opts.dryRun ? 'Would annotate' : 'Annotated'} ${written} of ${shas.length} commits (${lines} agent-written lines).`);
  if (!opts.dryRun && written) console.log(dim('Share them:  git push origin refs/notes/agentblame\nFetch them:  git fetch origin refs/notes/agentblame:refs/notes/agentblame'));
}
