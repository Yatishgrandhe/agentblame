// A throwaway git repo plus fake Claude Code transcripts that follow the
// transcript shapes src/sources/claude.js reads. Every file change is recorded
// with a ground-truth label per line in this.files.

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, utimesSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { genBlock } from './gen.js';

export const MIN = 60 * 1000;
export const ANCHOR = Date.parse('2026-05-27T09:00:00Z'); // coverage anchor (see docs)
export const BASE = Date.parse('2026-05-30T09:00:00Z');   // human code written 2 days before the session
export const SESSION0 = Date.parse('2026-06-01T09:00:00Z');
export const at = (min) => SESSION0 + min * MIN;

const iso = (ms) => new Date(ms).toISOString();

/** Lines of the LCS diff between two text arrays -> unified-style hunks (3 lines of context). */
export function makePatch(a, b, CTX = 3) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ t: ' ', s: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: '-', s: a[i] }); i++; }
    else { ops.push({ t: '+', s: b[j] }); j++; }
  }
  while (i < n) ops.push({ t: '-', s: a[i++] });
  while (j < m) ops.push({ t: '+', s: b[j++] });

  const changed = [];
  ops.forEach((o, k) => { if (o.t !== ' ') changed.push(k); });
  if (!changed.length) return [];
  const ranges = [];
  for (const k of changed) {
    const s = Math.max(0, k - CTX), e = Math.min(ops.length - 1, k + CTX);
    if (ranges.length && s <= ranges[ranges.length - 1][1] + 1) ranges[ranges.length - 1][1] = e;
    else ranges.push([s, e]);
  }
  const prefix = [];
  let op = 0, np = 0;
  for (const o of ops) {
    prefix.push([op, np]);
    if (o.t === ' ' || o.t === '-') op++;
    if (o.t === ' ' || o.t === '+') np++;
  }
  return ranges.map(([s, e]) => {
    const lines = [];
    let oc = 0, nc = 0;
    for (let k = s; k <= e; k++) {
      const o = ops[k];
      lines.push(o.t + o.s);
      if (o.t === ' ' || o.t === '-') oc++;
      if (o.t === ' ' || o.t === '+') nc++;
    }
    return {
      oldStart: oc ? prefix[s][0] + 1 : prefix[s][0],
      oldLines: oc,
      newStart: nc ? prefix[s][1] + 1 : prefix[s][1],
      newLines: nc,
      lines,
    };
  });
}

export class BenchRepo {
  constructor({ noAnchor = false } = {}) {
    this.noAnchor = noAnchor;
    this.root = realpathSync(mkdtempSync(join(tmpdir(), 'ab-bench-')));
    this.claudeDir = realpathSync(mkdtempSync(join(tmpdir(), 'ab-bench-claude-')));
    this.projDir = join(this.claudeDir, this.root.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(this.projDir, { recursive: true });
    this.files = new Map(); // rel -> { lines: [{text,label}], scored }
    this.used = new Set();
    this.toolN = 0;
    this.sessN = 0;
    this.git(['init', '-q', '-b', 'main']);
    // No background maintenance: it can still be writing into .git while cleanup() removes it.
    this.git(['config', 'gc.auto', '0']);
    this.git(['config', 'maintenance.auto', 'false']);
  }

  git(args, env = {}) {
    return execFileSync('git', args, {
      cwd: this.root,
      env: { ...process.env, ...env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  head() { return this.git(['rev-parse', 'HEAD']).trim(); }

  isClean() { return this.git(['status', '--porcelain']).trim() === ''; }

  sessionId(tag) { return `bench-${tag}-${++this.sessN}`; }

  append(sid, obj) { appendFileSync(join(this.projDir, `${sid}.jsonl`), JSON.stringify(obj) + '\n'); }

  prompt(sid, text, ts) {
    this.append(sid, {
      type: 'user', sessionId: sid, timestamp: iso(ts), cwd: this.root,
      message: { role: 'user', content: text },
    });
  }

  writeDisk(rel, lines, ts, scored) {
    const abs = join(this.root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    const content = lines.length ? lines.map((l) => l.text).join('\n') + '\n' : '';
    writeFileSync(abs, content);
    utimesSync(abs, ts / 1000, ts / 1000);
    this.files.set(rel, { lines, scored: scored ?? this.files.get(rel)?.scored ?? true });
  }

  /** An agent edit: writes the transcript pair and the file on disk. */
  edit(sid, rel, newLines, { ts, tool, legacy = false, scored } = {}) {
    for (const l of newLines) if (l.label === 'agent' && !l.session) l.session = sid; // ground truth for wrong-session scoring
    const prev = this.files.get(rel);
    const oldTexts = prev ? prev.lines.map((l) => l.text) : null;
    const newTexts = newLines.map((l) => l.text);
    const abs = join(this.root, rel);
    const content = newTexts.length ? newTexts.join('\n') + '\n' : '';
    const patch = oldTexts ? makePatch(oldTexts, newTexts) : [];
    const name = tool ?? (oldTexts ? 'Edit' : 'Write');
    const id = `toolu_${++this.toolN}`;

    let input;
    if (name === 'Write') {
      input = { file_path: abs, content };
    } else {
      const removed = [], added = [];
      let ctx = '';
      for (const h of patch) {
        for (const l of h.lines) {
          if (l[0] === '-') removed.push(l.slice(1));
          else if (l[0] === '+') added.push(l.slice(1));
          else if (!ctx) ctx = l.slice(1);
        }
      }
      input = { file_path: abs, old_string: removed.length ? removed.join('\n') : ctx, new_string: added.join('\n'), replace_all: false };
    }

    let result;
    if (!oldTexts) result = { type: 'create', filePath: abs, content, structuredPatch: [] };
    else if (name === 'Write') result = { type: 'update', filePath: abs, content, structuredPatch: patch, userModified: false, originalFile: oldTexts.join('\n') + '\n' };
    else result = { filePath: abs, structuredPatch: patch, userModified: false };

    this.append(sid, {
      type: 'assistant', sessionId: sid, timestamp: iso(ts), cwd: this.root,
      message: {
        role: 'assistant', model: 'claude-sonnet-5-5',
        content: [{ type: 'tool_use', id, name, input }],
      },
    });
    const resLine = {
      type: 'user', sessionId: sid, timestamp: iso(ts + 2000), cwd: this.root,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
    };
    if (!legacy) resLine.toolUseResult = result;
    this.append(sid, resLine);

    this.writeDisk(rel, newLines, ts, scored);
  }

  /**
   * An agent file creation through a Bash heredoc (`cat > rel <<'EOF'`), the way
   * agents often write files. The tool result is a plain success with no diff.
   */
  bashHeredoc(sid, rel, newLines, { ts } = {}) {
    for (const l of newLines) if (l.label === 'agent' && !l.session) l.session = sid;
    const id = `toolu_${++this.toolN}`;
    const body = newLines.map((l) => l.text).join('\n');
    const command = `cd ${this.root} && cat > ${rel} <<'EOF'\n${body}\nEOF`;
    this.append(sid, {
      type: 'assistant', sessionId: sid, timestamp: iso(ts), cwd: this.root,
      message: { role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] },
    });
    this.append(sid, {
      type: 'user', sessionId: sid, timestamp: iso(ts + 2000), cwd: this.root,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '' }] },
    });
    this.writeDisk(rel, newLines, ts);
  }

  /** A human change: file on disk only, no transcript. */
  human(rel, lines, ts, scored) { this.writeDisk(rel, lines, ts, scored); }

  /** Run git with fixed identities. `author` is set only when given, so rebases keep original author dates. */
  gitAs(args, { author, committer } = {}) {
    const env = { GIT_COMMITTER_NAME: 'bench', GIT_COMMITTER_EMAIL: 'bench@example.invalid' };
    if (author != null) Object.assign(env, { GIT_AUTHOR_NAME: 'bench', GIT_AUTHOR_EMAIL: 'bench@example.invalid', GIT_AUTHOR_DATE: iso(author) });
    if (committer != null) env.GIT_COMMITTER_DATE = iso(committer);
    return this.git(['-c', 'commit.gpgsign=false', ...args], env);
  }

  /** Commit everything. The committer date defaults to the author date. */
  commit(msg, ts, { committerTs = ts } = {}) {
    this.git(['add', '-A']);
    this.gitAs(['commit', '-q', '--allow-empty', '-m', msg], { author: ts, committer: committerTs });
  }

  /** `git commit --amend` of the staged tree: the author date stays, the committer date moves. */
  amend(committerTs) {
    this.git(['add', '-A']);
    this.gitAs(['commit', '-q', '--amend', '--no-edit'], { committer: committerTs });
  }

  /** A real `git rebase onto`, run on the current branch. The committer date of every replayed commit becomes committerTs. */
  rebase(onto, committerTs) {
    this.gitAs(['rebase', '-q', onto], { committer: committerTs });
  }

  /** A real `git rebase -i` with the todo list reordered to `order` (indexes into the oldest-first list). */
  rebaseReorder(upstream, order, committerTs) {
    const editor = `node ${join(dirname(fileURLToPath(import.meta.url)), 'seq-editor.js')}`;
    this.git(['-c', 'commit.gpgsign=false', 'rebase', '-q', '-i', upstream], {
      GIT_SEQUENCE_EDITOR: editor, GIT_EDITOR: 'true', AB_ORDER: order.join(','),
      GIT_COMMITTER_NAME: 'bench', GIT_COMMITTER_EMAIL: 'bench@example.invalid', GIT_COMMITTER_DATE: iso(committerTs),
    });
  }

  checkout(branch, { create = false } = {}) { this.git(['checkout', '-q', ...(create ? ['-b'] : []), branch]); }

  /** `git merge --squash` into the current branch, then one commit with the given dates. */
  squashMerge(branch, msg, ts, { committerTs = ts } = {}) {
    this.git(['merge', '--squash', '-q', branch]);
    this.commit(msg, ts, { committerTs });
  }

  /** git mv, keeping the truth entry. The new content is written with human() afterwards. */
  rename(from, to) {
    mkdirSync(dirname(join(this.root, to)), { recursive: true });
    this.git(['mv', from, to]);
    this.files.set(to, this.files.get(from));
    this.files.delete(from);
  }

  /** Record what a file should contain after a git operation changed the disk. verify() checks it. */
  setTruth(rel, lines, scored) { this.files.set(rel, { lines, scored: scored ?? this.files.get(rel)?.scored ?? true }); }

  dropTruth(rel) { this.files.delete(rel); }

  /** Throws when a recorded file differs from the disk: a wrong ground truth is worse than a failing bench. */
  verify() {
    for (const [rel, f] of this.files) {
      const abs = join(this.root, rel);
      const disk = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
      const want = f.lines.length ? f.lines.map((l) => l.text).join('\n') + '\n' : '';
      if (disk !== want) throw new Error(`ground truth does not match the disk for ${rel}`);
    }
  }

  softReset(sha) { this.git(['reset', '-q', '--soft', sha]); }

  /** Coverage anchor: an unrelated agent session 5 days before the scenario; excluded from scoring. */
  anchor(rng) {
    // Still make a first commit, so a scenario that starts on a branch has a main to go back to.
    if (this.noAnchor) { this.commit('start', ANCHOR); return; }
    const sid = this.sessionId('anchor');
    this.prompt(sid, 'Add a quick environment check script', ANCHOR);
    this.edit(sid, 'scripts/env-check.js', genBlock(rng, this.used, 8, 'agent', false), { ts: ANCHOR + MIN, scored: false });
    this.commit('add env check script', ANCHOR + 2 * MIN);
  }

  cleanup() {
    for (const p of [this.root, this.claudeDir]) {
      if (existsSync(p)) rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
