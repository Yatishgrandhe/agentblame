import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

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
 * Returns one entry per line: { commit, authorTime, committerTime, author, uncommitted }.
 */
export function blame(root, relPath) {
  let out;
  try { out = git(root, ['blame', '--line-porcelain', '-w', '-M', '-C', '--', relPath]); }
  catch { return null; }
  const lines = [];
  const commits = new Map();
  let cur = null;
  for (const l of out.split('\n')) {
    if (l.startsWith('\t')) { lines.push(cur); cur = null; continue; }
    const head = l.match(/^([0-9a-f]{40}) \d+ (\d+)/);
    if (head) {
      const sha = head[1];
      cur = commits.get(sha) || { commit: sha, uncommitted: /^0+$/.test(sha) };
      commits.set(sha, cur);
      continue;
    }
    if (!cur) continue;
    if (l.startsWith('author ')) cur.author = l.slice(7);
    else if (l.startsWith('author-time ')) cur.authorTime = Number(l.slice(12)) * 1000;
    else if (l.startsWith('committer-time ')) cur.committerTime = Number(l.slice(15)) * 1000;
  }
  return lines;
}

export function readNotes(root, ref = 'agentblame') {
  const out = new Map();
  let list;
  try { list = git(root, ['notes', `--ref=${ref}`, 'list']); } catch { return out; }
  for (const line of list.split('\n')) {
    const [noteSha, commit] = line.trim().split(/\s+/);
    if (!noteSha || !commit) continue;
    try { out.set(commit, JSON.parse(git(root, ['cat-file', '-p', noteSha]))); } catch {}
  }
  return out;
}
