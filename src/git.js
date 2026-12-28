import { execFile, execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { cpus } from 'node:os';

export function git(cwd, args, opts = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

export function repoRoot(cwd) {
  try { return realpathSync(git(cwd, ['rev-parse', '--show-toplevel']).trim()); } catch { return null; }
}

/**
 * Every checkout of the repository that `root` belongs to, from `git worktree list --porcelain`:
 * the main checkout first, then linked worktrees wherever they live (outside the repo directory too).
 * A worktree whose directory is gone but which git has not pruned yet is still listed, with its recorded path.
 * Returns [] when `root` is not in a repository or git is too old to know worktrees.
 */
export function worktrees(root) {
  let out;
  try { out = git(root, ['worktree', 'list', '--porcelain']); } catch { return []; }
  const list = [];
  for (const block of out.split(/\n\n+/)) {
    const m = block.match(/^worktree (.+)$/m);
    if (!m || /^bare$/m.test(block)) continue;
    let path = m[1];
    try { path = realpathSync(path); } catch { /* removed directory: keep the recorded path */ }
    list.push({ path, branch: (block.match(/^branch (.+)$/m) || [])[1] || null, prunable: /^prunable/m.test(block) });
  }
  return list;
}

export function trackedFiles(root) {
  return git(root, ['ls-files', '-z']).split('\0').filter(Boolean);
}

/**
 * `git blame --line-porcelain` on the working tree. We pass -w (ignore
 * whitespace) and -M/-C (follow moved/copied lines) so formatter runs and
 * refactors don't reset a line's origin commit.
 * Returns one entry per line: { commit, authorTime, committerTime, author, uncommitted, origPath }.
 * origPath is the path the line had in the commit that introduced it (`filename` in --line-porcelain).
 * It is per line, not per commit: one commit can bring lines in from several files.
 */
export function blame(root, relPath) {
  let out;
  try { out = git(root, BLAME_ARGS(relPath)); }
  catch { return null; }
  return parseBlame(out);
}

/** Same git call and same result as blame(), without blocking the event loop. */
export function blameAsync(root, relPath) {
  return new Promise((resolve) => {
    execFile('git', BLAME_ARGS(relPath), { cwd: root, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] }, (err, out) => {
      resolve(err ? null : parseBlame(out));
    });
  });
}

const BLAME_ARGS = (relPath) => ['blame', '--line-porcelain', '-w', '-M', '-C', '--', relPath];

function parseBlame(out) {
  const lines = [];
  let cur = null;
  for (const l of out.split('\n')) {
    if (l.startsWith('\t')) { lines.push(cur); cur = null; continue; }
    const head = l.match(/^([0-9a-f]{40}) \d+ (\d+)/);
    if (head) {
      // --line-porcelain repeats every header for every line, so each line gets its own object.
      cur = { commit: head[1], uncommitted: /^0+$/.test(head[1]), origPath: null };
      continue;
    }
    if (!cur) continue;
    if (l.startsWith('author ')) cur.author = l.slice(7);
    else if (l.startsWith('author-time ')) cur.authorTime = Number(l.slice(12)) * 1000;
    else if (l.startsWith('committer-time ')) cur.committerTime = Number(l.slice(15)) * 1000;
    else if (l.startsWith('filename ')) cur.origPath = unquoteC(l.slice(9));
  }
  return lines;
}

/** Git processes that run at once: enough to hide spawn latency, never all the cores. */
export function blameConcurrency() {
  return Math.max(1, Math.min(4, cpus().length - 1));
}

/**
 * Yields fn(item, index) for each item, in order, with at most `concurrency` calls running and
 * at most `window` calls started but not yet yielded. The window bounds the results held in
 * memory; a consumer that is slower than the workers just waits.
 */
export async function* mapOrdered(items, fn, { concurrency = 1, window = 16 } = {}) {
  let active = 0;
  const waiting = [];
  const run = async (item, i) => {
    if (active >= concurrency) await new Promise((r) => waiting.push(r));
    else active++;
    try { return await fn(item, i); }
    finally {
      const next = waiting.shift();
      if (next) next(); // hand the slot to the next waiter
      else active--;
    }
  };
  const pending = [];
  let started = 0;
  let consumed = 0;
  const fill = () => {
    while (started < items.length && started - consumed < window) {
      const i = started++;
      const p = run(items[i], i);
      p.catch(() => {}); // reported when awaited below, not as an unhandled rejection
      pending[i] = p;
    }
  };
  fill();
  for (let i = 0; i < items.length; i++) {
    const value = await pending[i];
    pending[i] = undefined;
    consumed = i + 1;
    fill();
    yield value;
  }
}

const C_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/** git quotes a path with C escapes when it has unusual characters: "a\tb", "\303\244" (octal bytes). */
function unquoteC(s) {
  if (s.length < 2 || s[0] !== '"' || s[s.length - 1] !== '"') return s;
  const cs = Array.from(s.slice(1, -1));
  const bytes = [];
  for (let i = 0; i < cs.length; i++) {
    if (cs[i] !== '\\') { bytes.push(...Buffer.from(cs[i], 'utf8')); continue; }
    const d = cs[++i];
    if (d in C_ESCAPES) bytes.push(C_ESCAPES[d]);
    else if (/[0-7]/.test(d)) {
      const oct = cs.slice(i, i + 3).join('').match(/^[0-7]{1,3}/)[0];
      bytes.push(parseInt(oct, 8));
      i += oct.length - 1;
    } else bytes.push(...Buffer.from(d, 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

export function readNotes(root, ref = 'agentblame') {
  const out = new Map();
  let list;
  try { list = git(root, ['notes', `--ref=${ref}`, 'list']); } catch { return out; }
  const pairs = [];
  for (const line of list.split('\n')) {
    const [noteSha, commit] = line.trim().split(/\s+/);
    if (noteSha && commit) pairs.push([noteSha, commit]);
  }
  if (!pairs.length) return out;
  // One `cat-file --batch` for all notes. Each reply is "<sha> <type> <size>\n<bytes>\n", or
  // "<sha> missing\n". Sizes count bytes, so slice the buffer, not a decoded string.
  let buf;
  try { buf = execFileSync('git', ['cat-file', '--batch'], { cwd: root, input: pairs.map((p) => p[0]).join('\n') + '\n', maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'ignore'] }); }
  catch { return out; }
  let pos = 0;
  for (const [, commit] of pairs) {
    const nl = buf.indexOf(10, pos);
    if (nl < 0) break;
    const head = buf.toString('utf8', pos, nl).split(' ');
    if (head[1] === 'missing') { pos = nl + 1; continue; }
    const size = Number(head[2]);
    pos = nl + 1 + size + 1;
    try { out.set(commit, JSON.parse(buf.toString('utf8', nl + 1, nl + 1 + size))); } catch {}
  }
  return out;
}
