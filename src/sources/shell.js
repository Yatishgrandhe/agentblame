import { basename, isAbsolute, join, normalize } from 'node:path';

/**
 * Recover the files a Bash command wrote with a heredoc. Supported forms:
 *
 *   cat > PATH <<'EOF' ... EOF        cat <<'EOF' > PATH       cat >> PATH <<EOF
 *   tee PATH <<EOF ... EOF            tee -a PATH <<EOF
 *
 * The delimiter can be any word, quoted or not; `<<-` strips leading tabs from
 * body and delimiter. Several heredocs may appear in one command, joined by
 * `&&`, `;`, `|` or newlines. Anything else that reads a heredoc
 * (`python3 - <<EOF`, `git commit -F - <<EOF`, `node -e`) writes no file this
 * module can name, so it yields nothing.
 *
 * This is a small shell reader, not a shell. It is built to be conservative:
 * when a path or a directory cannot be known for certain (it contains `$` or a
 * backtick, a `cd` target is unresolvable), the write is dropped.
 */

const OPS = ['&&', '||', '>>', '>&', '&>', '>|', '<<<', '<<-', '<<', '<', '>', ';', '|', '&'];
const SEPARATORS = new Set(['&&', '||', ';', '|', '&']);
const WRITE_OPS = new Set(['>', '>>', '>|']);
const BARE = /[ \t&;|<>]/;
const PREFIX_WORDS = new Set(['(', '{', '!']);

/**
 * @param {string} command  the Bash tool's input.command
 * @param {string|null} cwd  working directory of the call (transcript line cwd)
 * @param {string|null} home home directory, for a leading ~
 * @returns {{ file: string, body: string[] }[]} one entry per written file, absolute path
 */
export function heredocWrites(command, cwd = null, home = null) {
  if (typeof command !== 'string' || !command.includes('<<')) return [];
  const lines = command.split('\n');
  const writes = []; // { file, append, heredoc }
  let dir = cwd || null;
  let i = 0;
  while (i < lines.length) {
    const toks = tokenize(lines[i++]);
    const segs = [[]];
    for (const t of toks) {
      if (t.kind === 'op') segs.push([]);
      else segs[segs.length - 1].push(t);
    }
    // Resolve paths as the shell would, in order: a `cd` applies to later segments.
    for (const seg of segs) {
      const cmd = commandOf(seg);
      if (!cmd) continue;
      if (cmd.name === 'cd') { dir = cdTarget(cmd.args, dir, home); continue; }
      const hds = seg.filter((t) => t.kind === 'heredoc');
      if (!hds.length) continue;
      const hd = hds[hds.length - 1]; // the last heredoc is the command's stdin
      for (const t of writeTargets(cmd, seg)) {
        writes.push({ file: resolvePath(t.path, dir, home), append: t.append, heredoc: hd });
      }
    }
    // Bodies start on the line after the command, one per heredoc, in order.
    for (const h of toks) {
      if (h.kind !== 'heredoc') continue;
      const body = [];
      let closed = false;
      while (i < lines.length) {
        const raw = lines[i++];
        const line = h.strip ? raw.replace(/^\t+/, '') : raw;
        if (line === h.delim) { closed = true; break; }
        body.push(line);
      }
      h.body = closed ? body : null;
    }
  }

  const byFile = new Map();
  for (const w of writes) {
    if (!w.file || !w.heredoc.body) continue; // unresolvable path, or an unterminated heredoc
    const prev = byFile.get(w.file);
    if (w.append && prev) prev.body = prev.body.concat(w.heredoc.body);
    else byFile.set(w.file, { file: w.file, body: w.heredoc.body.slice() });
  }
  return [...byFile.values()];
}

/** Resolve a path the way the shell would; null when it cannot be known for certain. */
export function resolvePath(p, dir, home) {
  if (typeof p !== 'string' || !p || /[$`]/.test(p)) return null;
  if (p === '/dev/null' || p.startsWith('/dev/')) return null;
  let q = p;
  if (q === '~' || q.startsWith('~/')) {
    if (!home) return null;
    q = home + q.slice(1);
  }
  if (isAbsolute(q)) return normalize(q);
  if (!dir) return null;
  return join(dir, q);
}

function cdTarget(args, dir, home) {
  const a = args.find((t) => t.value !== '--' && !/^-[LPe]+$/.test(t.value));
  if (!a) return home || null;
  if (a.value === '-') return null;
  return resolvePath(a.value, dir, home);
}

function commandOf(seg) {
  const words = seg.filter((t) => t.kind === 'word');
  let k = 0;
  while (k < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[k].value) || PREFIX_WORDS.has(words[k].value))) k++;
  if (k >= words.length) return null;
  return { name: basename(words[k].value), args: words.slice(k + 1) };
}

function writeTargets(cmd, seg) {
  if (cmd.name === 'cat') {
    const r = seg.filter((t) => t.kind === 'redir' && WRITE_OPS.has(t.op)).pop();
    return r ? [{ path: r.value, append: r.op === '>>' }] : [];
  }
  if (cmd.name === 'tee') {
    const append = cmd.args.some((a) => a.value === '--append' || /^-[a-zA-Z]*a/.test(a.value));
    return cmd.args.filter((a) => !a.value.startsWith('-')).map((a) => ({ path: a.value, append }));
  }
  return [];
}

/**
 * Split one line into tokens. `word` carries its end offset so `2>file` can be
 * told apart from `2 >file`. Heredoc operators become `heredoc` tokens whose
 * body is filled in by the caller; redirections become `redir` tokens; command
 * separators become `op` tokens.
 */
function tokenize(line) {
  const toks = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '#') break; // comment to end of line
    const op = OPS.find((o) => line.startsWith(o, i));
    if (!op) {
      const w = readWord(line, i);
      toks.push({ kind: 'word', value: w.value, end: w.end });
      i = w.end > i ? w.end : i + 1;
      continue;
    }
    const start = i;
    i += op.length;
    if (op === '<<' || op === '<<-') {
      const w = readWord(line, i);
      i = w.end;
      toks.push({ kind: 'heredoc', delim: w.value, strip: op === '<<-', body: null });
    } else if (op === '<<<' || op === '<') {
      i = readWord(line, i).end; // here-string or input redirect: not a write
    } else if (SEPARATORS.has(op)) {
      toks.push({ kind: 'op', op });
    } else {
      // Output redirections. A bare fd number right before the operator (2>, 2>&1) is dropped.
      const prev = toks[toks.length - 1];
      if (prev && prev.kind === 'word' && prev.end === start && /^\d+$/.test(prev.value)) toks.pop();
      const w = readWord(line, i);
      i = w.end;
      if (op === '>&') continue; // fd duplication such as >&2
      toks.push({ kind: 'redir', op: op === '&>' ? '>' : op, value: w.value });
    }
  }
  return toks;
}

/** Read one shell word starting at `i` (skipping leading blanks), removing quotes and backslashes. */
function readWord(s, i) {
  while (s[i] === ' ' || s[i] === '\t') i++;
  let value = '';
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'") {
      i++;
      while (i < s.length && s[i] !== c) {
        if (c === '"' && s[i] === '\\' && i + 1 < s.length) { value += s[i + 1]; i += 2; }
        else value += s[i++];
      }
      i++; // closing quote
      continue;
    }
    if (c === '\\' && i + 1 < s.length) { value += s[i + 1]; i += 2; continue; }
    if (BARE.test(c)) break;
    value += c;
    i++;
  }
  return { value, end: i };
}
