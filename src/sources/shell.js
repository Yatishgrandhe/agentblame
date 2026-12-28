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
 * when a path or a directory cannot be known for certain, the write is dropped.
 * It follows `cd`, simple `NAME=literal` assignments (plus `$HOME` and `$PWD`)
 * and `( ... )` subshells, because agents use all of them. It gives up on what
 * it cannot follow: a write inside `if`/`for`/`while`/`case` or a function,
 * after `||`, inside `$(...)`, or a path built from a variable it has not seen
 * assigned a literal.
 */

const OPS = ['&&', '||', '>>', '>&', '&>', '>|', '<<<', '<<-', '<<', '<', '>', ';', '|', '&'];
const SEPARATORS = new Set(['&&', '||', ';', '|', '&']);
const WRITE_OPS = new Set(['>', '>>', '>|']);
const BARE = /[ \t&;|<>]/;
const PREFIX_WORDS = new Set(['(', '{', '!']);
const OPEN_CONTROL = new Set(['if', 'while', 'until', 'for', 'case', 'select', 'function']);
const CLOSE_CONTROL = new Set(['fi', 'done', 'esac']);
const TESTS = new Set(['[', '[[', 'test']);
const DECLARE = new Set(['export', 'local', 'declare', 'typeset', 'readonly']);
// Variable references stay in a word as \u0001NAME\u0002 until their value is known.
// Whatever the reader cannot evaluate becomes \u0003, which poisons the word.
const VAR_OPEN = '\u0001', VAR_CLOSE = '\u0002', POISON = '\u0003';
const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/;
const SAFE_VALUE = /^[^\s*?[\]{}'"\\$`;&|<>()!#]*$/; // a value that cannot split, glob or expand
// Commands that remove, move or rewrite a file after the heredoc created it.
const REWRITERS = new Set(['rm', 'mv', 'unlink', 'truncate', 'ed', 'ex', 'sponge', 'shred']);
const GIT_REWRITERS = new Set(['rm', 'mv', 'checkout', 'restore', 'reset', 'stash', 'clean', 'switch']);

/**
 * @param {string} command  the Bash tool's input.command
 * @param {string|null} cwd  working directory of the call (transcript line cwd)
 * @param {string|null} home home directory, for a leading ~
 * @returns {{ file: string, body: string[] }[]} one entry per written file, absolute path
 */
export function heredocWrites(command, cwd = null, home = null) {
  if (typeof command !== 'string' || !command.includes('<<')) return [];
  return scanShell(command, cwd, home).writes.map(({ file, body }) => ({ file, body }));
}

/**
 * Like heredocWrites, plus what a caller needs to judge how sure a write is:
 *   lead   nothing ran before the write that could have failed or been skipped
 *          (a background command reports success before it runs)
 *   unsure indexes of body lines whose text the shell would have changed
 *          (an unquoted delimiter expands `$`, backticks and backslashes)
 * `commands` lists every simple command seen, in order, as { name, args }.
 */
export function scanShell(command, cwd = null, home = null) {
  if (typeof command !== 'string') return { writes: [], commands: [] };
  const lines = command.split('\n');
  const found = []; // { file, append, heredoc, lead }
  const commands = [];
  const touched = []; // commands that may rewrite or remove a file the heredoc wrote
  let vars = new Map(); // NAME -> literal value
  let dir = cwd || null;
  const stack = []; // saved { dir, vars } for ( ... ) subshells
  let depth = 0; // nesting of if/for/while/case and of function definitions
  let subst = 0; // open $( ... ) on earlier words
  let ran = false; // a command, not a bare assignment, has run before this point
  let i = 0;

  while (i < lines.length) {
    const toks = tokenize(lines[i++]);
    const segs = [{ toks: [], sep: null }];
    for (const t of toks) {
      if (t.kind === 'op') segs.push({ toks: [], sep: t.op });
      else segs[segs.length - 1].toks.push(t);
    }
    let afterOr = false; // the segment may not run: until the next `;` or newline
    for (const seg of segs) {
      if (seg.sep === ';' || seg.sep === '&') afterOr = false;
      else if (seg.sep === '||') afterOr = true;
      const words = seg.toks.map((t) => (t.kind === 'word' ? { ...t } : t));
      // ( opens a subshell, whose cd and assignments end at the matching ).
      while (words[0]?.kind === 'word' && words[0].value.startsWith('(')) {
        stack.push({ dir, vars: new Map(vars) });
        words[0].value = words[0].value.slice(1);
        if (!words[0].value) words.shift();
      }
      let closes = 0;
      for (let w = words.length - 1; stack.length > closes && w >= 0 && words[w].kind === 'word'; w--) {
        const v = words[w].value;
        if (!v.endsWith(')') || v.includes('(') || v.includes('$')) break;
        closes++;
        words[w].value = v.slice(0, -1);
        if (!words[w].value) words.splice(w, 1);
      }
      const inSubst = subst > 0;
      for (const t of seg.toks) if (t.kind === 'word') subst = Math.max(0, subst + count(t.value, '\u0003(') - count(t.value, ')'));
      const cond = depth > 0 || afterOr || inSubst;

      const cmd = commandOf(words);
      const assigns = assignmentsOf(words, cmd);
      for (const a of assigns) {
        const v = cond ? null : assignedValue(a, vars, dir, home);
        if (v == null) vars.delete(a.name); else vars.set(a.name, v);
      }
      if (cmd) {
        commands.push({ name: cmd.name, args: cmd.args.map((a) => a.value) });
        if (OPEN_CONTROL.has(cmd.name) || /\(\)$/.test(cmd.name) || cmd.args[0]?.value === '()') depth++;
        else if (CLOSE_CONTROL.has(cmd.name)) depth = Math.max(0, depth - 1);
        else if (cmd.name === 'cd') dir = cond ? null : cdTarget(cmd.args, dir, home, vars);
        else if (cmd.name === 'pushd' || cmd.name === 'popd') dir = null;
        else if (cmd.name === 'unset') for (const a of cmd.args) vars.delete(a.value);
        else if (isRewriter(cmd)) touched.push(cmd);
        const hds = words.filter((t) => t.kind === 'heredoc');
        if (hds.length && !cond) {
          const hd = hds[hds.length - 1]; // the last heredoc is the command's stdin
          for (const t of writeTargets(cmd, words)) {
            const p = expandWord(t.path, vars, dir, home);
            found.push({ file: p == null ? null : resolvePath(p, dir, home), append: t.append, heredoc: hd, lead: !ran && stack.length === 0 });
          }
        }
        if (!OPEN_CONTROL.has(cmd.name) && !CLOSE_CONTROL.has(cmd.name)) ran = true;
        // `[ -f x ] && cat > f <<EOF`: the write depends on a test the transcript does not show the result of.
        if (TESTS.has(cmd.name)) afterOr = true;
      }
      for (; closes > 0 && stack.length; closes--) ({ dir, vars } = stack.pop());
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
  for (const w of found) {
    if (!w.file || !w.heredoc.body) continue; // unresolvable path, or an unterminated heredoc
    const unsure = w.heredoc.quoted ? [] : w.heredoc.body.flatMap((l, k) => (/[$`\\]/.test(l) ? [k] : []));
    const prev = byFile.get(w.file);
    if (w.append && prev) {
      const base = prev.body.length;
      prev.body = prev.body.concat(w.heredoc.body);
      prev.unsure = prev.unsure.concat(unsure.map((k) => k + base));
      prev.lead = prev.lead && w.lead;
    } else byFile.set(w.file, { file: w.file, body: w.heredoc.body.slice(), unsure, lead: w.lead });
  }
  const writes = [...byFile.values()].filter((w) => !touched.some((c) => touches(c, w.file, dir, home)));
  return { writes, commands };
}

const count = (s, needle) => s.split(needle).length - 1;

function isRewriter(cmd) {
  // sed and perl only rewrite a file with -i / --in-place; without it they just read.
  if (cmd.name === 'sed' || cmd.name === 'perl') return cmd.args.some((a) => /^-[a-zA-Z]*i/.test(a.value) || a.value.startsWith('--in-place'));
  if (REWRITERS.has(cmd.name)) return true;
  if (cmd.name !== 'git') return false;
  const sub = cmd.args.find((a) => !a.value.startsWith('-'));
  return !!sub && GIT_REWRITERS.has(sub.value);
}

/** Does a later rm/mv/sed/git-checkout... name this file, by full path or by file name? Then the heredoc body is not what stayed on disk. */
function touches(cmd, file, dir, home) {
  const name = basename(file);
  return cmd.args.some((a) => {
    const v = a.value.replace(/[\u0001\u0002\u0003]/g, '');
    return v === file || basename(v) === name || (dir && resolvePath(v, dir, home) === file);
  });
}

/**
 * Commands a Bash call ran, for judging what a diff of the working tree means.
 * `git checkout`, `pull`, `merge`, `rebase`, `stash`, `reset`, `restore`,
 * `cherry-pick`, `revert`, `apply`, `am`, `clone`, `mv` and the like write files
 * whose text someone else authored, so a diff after them is not the agent's work.
 */
export function bringsInForeignContent(command) {
  if (typeof command !== 'string' || !command.includes('git')) return false;
  const FOREIGN = new Set(['checkout', 'switch', 'pull', 'merge', 'rebase', 'stash', 'reset', 'restore', 'cherry-pick', 'revert', 'apply', 'am', 'clone', 'read-tree', 'submodule', 'worktree', 'mv', 'fetch']);
  for (const c of scanShell(command).commands) {
    if (c.name !== 'git') continue;
    // skip git's own options, including `-C dir` and `-c k=v`, to reach the subcommand
    for (let k = 0; k < c.args.length; k++) {
      const a = c.args[k];
      if (a === '-C' || a === '-c' || a === '--git-dir' || a === '--work-tree') { k++; continue; }
      if (a.startsWith('-')) continue;
      if (FOREIGN.has(a)) return true;
      break;
    }
  }
  return false;
}

/** Resolve a path the way the shell would; null when it cannot be known for certain. */
export function resolvePath(p, dir, home) {
  if (typeof p !== 'string' || !p || /[$`\u0001\u0002\u0003]/.test(p)) return null;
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

/** Replace variable references with their known values; null if any is unknown or the word has a substitution. */
function expandWord(value, vars, dir, home) {
  if (typeof value !== 'string' || value.includes(POISON)) return null;
  let ok = true;
  const out = value.replace(/\u0001([A-Za-z_][A-Za-z0-9_]*)\u0002/g, (_, name) => {
    const v = vars.get(name) ?? (name === 'HOME' && home ? home : name === 'PWD' && dir ? dir : undefined);
    if (v === undefined) { ok = false; return ''; }
    return v;
  });
  return ok ? out : null;
}

/** The value a NAME=value word gives NAME, or null when it is not a plain literal. */
function assignedValue(a, vars, dir, home) {
  let v = a.value;
  if (a.tilde && (v === '~' || v.startsWith('~/'))) {
    if (!home) return null;
    v = home + v.slice(1);
  }
  v = expandWord(v, vars, dir, home);
  return v != null && SAFE_VALUE.test(v) ? v : null;
}

function assignmentsOf(words, cmd) {
  const out = [];
  const take = (t) => {
    const m = t.kind === 'word' && ASSIGN.exec(t.value);
    if (m) out.push({ name: m[1], value: m[2], tilde: /^[A-Za-z_][A-Za-z0-9_]*=~/.test(t.raw || '') });
  };
  if (!cmd) { for (const t of words) take(t); return out; }
  if (DECLARE.has(cmd.name)) for (const t of cmd.args) take(t);
  return out;
}

function cdTarget(args, dir, home, vars) {
  const a = args.find((t) => t.value !== '--' && !/^-[LPe@]+$/.test(t.value));
  if (!a) return home || null;
  if (a.value === '-') return null;
  const p = expandWord(a.value, vars, dir, home);
  return p == null ? null : resolvePath(p, dir, home);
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
    if (c === '#' && (i === 0 || /[ \t;&|(]/.test(line[i - 1]))) break; // comment to end of line
    const op = OPS.find((o) => line.startsWith(o, i));
    if (!op) {
      const w = readWord(line, i);
      toks.push({ kind: 'word', value: w.value, raw: line.slice(i, w.end), end: w.end });
      i = w.end > i ? w.end : i + 1;
      continue;
    }
    const start = i;
    i += op.length;
    if (op === '<<' || op === '<<-') {
      const w = readWord(line, i, true);
      toks.push({ kind: 'heredoc', delim: w.value, strip: op === '<<-', quoted: /['"\\]/.test(line.slice(i, w.end)), body: null });
      i = w.end;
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

/**
 * Read one shell word starting at `i` (skipping leading blanks), removing quotes
 * and backslashes. Unless `literal`, `$NAME` and `${NAME}` become placeholders and
 * every other expansion poisons the word.
 */
function readWord(s, i, literal = false) {
  while (s[i] === ' ' || s[i] === '\t') i++;
  let value = '';
  const dollar = () => {
    if (literal) { value += '$'; i++; return; }
    const m = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/.exec(s.slice(i, i + 80));
    if (m) { value += VAR_OPEN + (m[1] || m[2]) + VAR_CLOSE; i += m[0].length; return; }
    value += POISON + (s[i + 1] === '(' ? '(' : '');
    i += s[i + 1] === '(' ? 2 : 1;
  };
  while (i < s.length) {
    const c = s[i];
    if (c === "'") {
      i++;
      while (i < s.length && s[i] !== "'") value += s[i++];
      i++; // closing quote
      continue;
    }
    if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length) { value += s[i + 1]; i += 2; }
        else if (s[i] === '$') dollar();
        else if (s[i] === '`') { value += literal ? '`' : POISON; i++; }
        else value += s[i++];
      }
      i++; // closing quote
      continue;
    }
    if (c === '\\' && i + 1 < s.length) { value += s[i + 1]; i += 2; continue; }
    if (c === '$') { dollar(); continue; }
    if (c === '`') { value += literal ? '`' : POISON; i++; continue; }
    if (BARE.test(c)) break;
    value += c;
    i++;
  }
  return { value, end: i };
}
