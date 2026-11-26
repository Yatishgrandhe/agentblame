import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heredocWrites } from '../src/sources/shell.js';

const CWD = '/repo';
const HOME = '/home/u';
const w = (cmd, cwd = CWD) => heredocWrites(cmd, cwd, HOME);

test('cat > PATH <<\'EOF\' writes the body to PATH', () => {
  assert.deepEqual(w("cat > /repo/src/a.tsx <<'EOF'\nline one\n  line two\nEOF"), [
    { file: '/repo/src/a.tsx', body: ['line one', '  line two'] },
  ]);
});

test('unquoted and double-quoted delimiters', () => {
  assert.deepEqual(w('cat > /repo/a.js <<EOF\nx\nEOF').map((e) => e.body), [['x']]);
  assert.deepEqual(w('cat > /repo/a.js <<"EOF"\ny\nEOF').map((e) => e.body), [['y']]);
});

test('any delimiter word works, not only EOF', () => {
  assert.deepEqual(w("cat > /repo/a.js <<'CODE_END'\nconst a = 1;\nCODE_END").map((e) => e.body), [['const a = 1;']]);
});

test('<<- strips leading tabs from the body and the delimiter', () => {
  const cmd = 'cat > /repo/t.js <<-EOF\n\tif (x) {\n\t\treturn 1;\n\t}\n\tEOF';
  assert.deepEqual(w(cmd), [{ file: '/repo/t.js', body: ['if (x) {', 'return 1;', '}'] }]);
});

test('<<- with tab-indented delimiter still terminates; body without <<- keeps its tabs', () => {
  assert.deepEqual(w('cat > /repo/t.js <<-EOF\n\tone\n\tEOF').map((e) => e.body), [['one']]);
  assert.deepEqual(w('cat > /repo/t.js <<EOF\n\tone\nEOF').map((e) => e.body), [['\tone']]);
});

test('cat <<\'EOF\' > PATH: the redirection can follow the heredoc', () => {
  assert.deepEqual(w("cat <<'EOF' > /repo/b.js\nexport const b = 2;\nEOF"), [
    { file: '/repo/b.js', body: ['export const b = 2;'] },
  ]);
});

test('cat >> PATH <<\'EOF\' appends to a file written earlier in the same command', () => {
  const cmd = "cat > /repo/c.js <<'EOF'\nfirst\nEOF\ncat >> /repo/c.js <<'EOF'\nsecond\nEOF";
  assert.deepEqual(w(cmd), [{ file: '/repo/c.js', body: ['first', 'second'] }]);
});

test('a later > write replaces an earlier one for the same file', () => {
  const cmd = "cat > /repo/c.js <<'A' && cat > /repo/c.js <<'B'\nfirst\nA\nsecond\nB";
  assert.deepEqual(w(cmd), [{ file: '/repo/c.js', body: ['second'] }]);
});

test('tee PATH <<\'EOF\' and tee -a PATH <<EOF', () => {
  assert.deepEqual(w("tee /repo/t1.js <<'EOF'\nA\nEOF"), [{ file: '/repo/t1.js', body: ['A'] }]);
  assert.deepEqual(w('tee -a /repo/t2.js <<EOF\nB\nEOF'), [{ file: '/repo/t2.js', body: ['B'] }]);
});

test('several heredocs in one command, joined by && and by newlines', () => {
  const cmd = [
    "cat > /repo/one.js <<'A' && cat > /repo/two.js <<'B'",
    'first body',
    'A',
    'second body',
    'B',
    "cat > /repo/three.js <<'C'",
    'third body',
    'C',
  ].join('\n');
  assert.deepEqual(w(cmd), [
    { file: '/repo/one.js', body: ['first body'] },
    { file: '/repo/two.js', body: ['second body'] },
    { file: '/repo/three.js', body: ['third body'] },
  ]);
});

test('a relative path resolves against the call cwd', () => {
  assert.deepEqual(w("cat > src/x.js <<'EOF'\nq\nEOF", '/work/proj'), [{ file: '/work/proj/src/x.js', body: ['q'] }]);
});

test('a relative path after cd with an absolute dir resolves against that dir', () => {
  assert.deepEqual(w("cd /abs/site && cat > src/c.tsx <<'EOF'\nz\nEOF", '/elsewhere'), [
    { file: '/abs/site/src/c.tsx', body: ['z'] },
  ]);
});

test('a relative cd is resolved against the call cwd, and later relative paths follow it', () => {
  const cmd = "cd sub && cat > f.js <<'EOF'\nk\nEOF\ncat > g.js <<'EOF'\nm\nEOF";
  assert.deepEqual(w(cmd, '/repo'), [
    { file: '/repo/sub/f.js', body: ['k'] },
    { file: '/repo/sub/g.js', body: ['m'] },
  ]);
});

test('a cd earlier in the command changes the base only for later segments', () => {
  const cmd = "cat > a.js <<'EOF'\nx\nEOF\ncd /other && cat > b.js <<'EOF'\ny\nEOF";
  assert.deepEqual(w(cmd, '/repo'), [
    { file: '/repo/a.js', body: ['x'] },
    { file: '/other/b.js', body: ['y'] },
  ]);
});

test('a leading ~ expands to the home directory', () => {
  assert.deepEqual(w("cat > ~/notes.md <<'EOF'\nhi\nEOF", '/repo'), [{ file: '/home/u/notes.md', body: ['hi'] }]);
});

test('paths containing $ or a backtick are unresolvable and produce nothing', () => {
  assert.deepEqual(w("cat > $DEST/a.js <<'EOF'\nx\nEOF"), []);
  assert.deepEqual(w("cat > /repo/`date`.js <<'EOF'\nx\nEOF"), []);
  assert.deepEqual(w("cd $HOME && cat > a.js <<'EOF'\nx\nEOF"), []);
});

test('writing to /dev/null produces nothing', () => {
  assert.deepEqual(w("cat > /dev/null <<'EOF'\nx\nEOF"), []);
});

test('a heredoc fed to a command that is not cat or tee produces nothing', () => {
  assert.deepEqual(w("python3 - <<'EOF'\nprint(1)\nEOF"), []);
  assert.deepEqual(w("git commit -F - <<'EOF'\nmessage\nEOF"), []);
  assert.deepEqual(w("node - <<'EOF'\nconsole.log(1)\nEOF"), []);
  assert.deepEqual(w("sqlite3 db.sqlite <<'EOF'\nselect 1;\nEOF"), []);
});

test('a plain redirection to a file is not a heredoc write', () => {
  assert.deepEqual(w('cat /repo/a.js > /repo/b.js'), []);
  assert.deepEqual(w('echo hi > /repo/b.js'), []);
});

test('an unterminated heredoc produces nothing', () => {
  assert.deepEqual(w("cat > /repo/a.js <<'EOF'\nno end marker here"), []);
});

test('a 2> redirection does not hide the heredoc target', () => {
  assert.deepEqual(w("cat 2>/dev/null > /repo/e.js <<'EOF'\nok\nEOF").map((e) => e.file), ['/repo/e.js']);
});

test('a heredoc body containing shell-looking text is taken literally', () => {
  const cmd = "cat > /repo/s.sh <<'EOF'\necho \"$HOME\" && rm -rf x\n# not a comment\nEOF";
  assert.deepEqual(w(cmd), [{ file: '/repo/s.sh', body: ['echo "$HOME" && rm -rf x', '# not a comment'] }]);
});

test('non-string or heredoc-free input is ignored', () => {
  assert.deepEqual(heredocWrites(undefined, CWD, HOME), []);
  assert.deepEqual(w('ls -la'), []);
});
