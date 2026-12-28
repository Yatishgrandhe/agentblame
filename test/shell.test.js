import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bringsInForeignContent, heredocWrites, scanShell } from '../src/sources/shell.js';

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
  assert.deepEqual(w("cd $(pwd)/sub && cat > a.js <<'EOF'\nx\nEOF"), []);
  assert.deepEqual(w("cat > \"$(pwd)/a.js\" <<'EOF'\nx\nEOF"), []);
});

test('$HOME and $PWD are known; any other variable only after it was assigned a literal', () => {
  assert.deepEqual(w("cat > $HOME/n.md <<'EOF'\nh\nEOF"), [{ file: '/home/u/n.md', body: ['h'] }]);
  assert.deepEqual(w("cd $HOME && cat > a.js <<'EOF'\nx\nEOF"), [{ file: '/home/u/a.js', body: ['x'] }]);
  assert.deepEqual(w("cat > ${PWD}/p.js <<'EOF'\nx\nEOF", '/work'), [{ file: '/work/p.js', body: ['x'] }]);
  assert.deepEqual(w("cat > $DEST/a.js <<'EOF'\nx\nEOF"), []);
});

test('a variable assigned a literal path earlier in the command is expanded', () => {
  assert.deepEqual(w("D=/repo/src\ncat > $D/a.js <<'EOF'\nx\nEOF"), [{ file: '/repo/src/a.js', body: ['x'] }]);
  assert.deepEqual(w("D=/repo/src; cat > \"$D/b.js\" <<'EOF'\ny\nEOF"), [{ file: '/repo/src/b.js', body: ['y'] }]);
  assert.deepEqual(w("export OUT=/repo/out && cat > ${OUT}/c.js <<'EOF'\nz\nEOF"), [{ file: '/repo/out/c.js', body: ['z'] }]);
  assert.deepEqual(w("A=/repo B=$A/lib; cat > $B/d.js <<'EOF'\nq\nEOF"), [{ file: '/repo/lib/d.js', body: ['q'] }]); // assignments expand left to right
  assert.deepEqual(w("A=/repo; B=$A/lib; cat > $B/d.js <<'EOF'\nq\nEOF"), [{ file: '/repo/lib/d.js', body: ['q'] }]);
  assert.deepEqual(w("D=lib; cd /repo && cat > $D/e.js <<'EOF'\nr\nEOF"), [{ file: '/repo/lib/e.js', body: ['r'] }]);
});

test('a variable that is not a plain literal stays unknown', () => {
  assert.deepEqual(w("D=$(git rev-parse --show-toplevel); cat > $D/a.js <<'EOF'\nx\nEOF"), []);
  assert.deepEqual(w("D=`pwd`; cat > $D/a.js <<'EOF'\nx\nEOF"), []);
  assert.deepEqual(w("D='/a b'; cat > $D/a.js <<'EOF'\nx\nEOF"), []); // would split into two words
  assert.deepEqual(w("D=/repo/*; cat > $D/a.js <<'EOF'\nx\nEOF"), []);
  assert.deepEqual(w("D=/repo; unset D; cat > $D/a.js <<'EOF'\nx\nEOF"), []);
  assert.deepEqual(w("D=/repo cat > $D/a.js <<'EOF'\nx\nEOF"), []); // a prefix assignment is not visible to its own command line
});

test('a single-quoted $VAR is the literal text, not a reference', () => {
  assert.deepEqual(w("D=/repo; cat > '$D/a.js' <<'EOF'\nx\nEOF"), []);
});

test('writes the shell may not run are dropped: inside if/for/while, after ||, after a test, in $( )', () => {
  assert.deepEqual(w("if [ ! -f /repo/a.js ]; then\n  cat > /repo/a.js <<'EOF'\nx\nEOF\nfi"), []);
  assert.deepEqual(w("for f in a b; do cat > /repo/$f.js <<'EOF'\nx\nEOF\ndone"), []);
  assert.deepEqual(w("test -f /repo/a.js || cat > /repo/a.js <<'EOF'\nx\nEOF"), []);
  assert.deepEqual(w("[ -f /repo/a.js ] && cat > /repo/a.js <<'EOF'\nx\nEOF"), []);
  assert.deepEqual(w("X=$(cat > /repo/a.js <<'EOF'\nx\nEOF\n)"), []);
  // the condition ends at the next ; or newline, and the heredoc body is still consumed correctly
  assert.deepEqual(w("true || echo no; cat > /repo/b.js <<'EOF'\ny\nEOF"), [{ file: '/repo/b.js', body: ['y'] }]);
  assert.deepEqual(w("if true; then echo hi; fi\ncat > /repo/c.js <<'EOF'\nz\nEOF"), [{ file: '/repo/c.js', body: ['z'] }]);
});

test('a function body is not a write until called, so it is dropped', () => {
  assert.deepEqual(w("mk() {\n  cat > /repo/a.js <<'EOF'\nx\nEOF\n}\nmk"), []);
});

test('a cd or assignment inside ( ... ) ends with the subshell', () => {
  const cmd = "(cd /other && cat > a.js <<'EOF'\nx\nEOF\n)\ncat > b.js <<'EOF'\ny\nEOF";
  assert.deepEqual(w(cmd, '/repo'), [
    { file: '/other/a.js', body: ['x'] },
    { file: '/repo/b.js', body: ['y'] },
  ]);
  assert.deepEqual(w("(D=/x); cat > $D/a.js <<'EOF'\nq\nEOF"), []);
});

test('pushd and popd make the directory unknown', () => {
  assert.deepEqual(w("pushd sub >/dev/null && cat > a.js <<'EOF'\nx\nEOF"), []);
  assert.deepEqual(w("pushd sub >/dev/null && cat > /abs/a.js <<'EOF'\nx\nEOF"), [{ file: '/abs/a.js', body: ['x'] }]);
});

test('an unquoted delimiter expands $, backticks and backslashes, so those body lines are marked unsure', () => {
  const [e] = scanShell("cat > /repo/s.sh <<EOF\nplain\necho $HOME\n`date`\nit\\'s\nEOF", CWD, HOME).writes;
  assert.deepEqual(e.body, ['plain', 'echo $HOME', '`date`', "it\\'s"]);
  assert.deepEqual(e.unsure, [1, 2, 3]);
  const [q] = scanShell("cat > /repo/s.sh <<'EOF'\necho $HOME\nEOF", CWD, HOME).writes;
  assert.deepEqual(q.unsure, []);
  const [dq] = scanShell('cat > /repo/s.sh <<"EOF"\necho $HOME\nEOF', CWD, HOME).writes;
  assert.deepEqual(dq.unsure, []);
});

test('appending keeps unsure indexes aligned with the joined body', () => {
  const cmd = "cat > /repo/a <<EOF\none\nEOF\ncat >> /repo/a <<EOF\n$two\nEOF";
  const [e] = scanShell(cmd, CWD, HOME).writes;
  assert.deepEqual(e.body, ['one', '$two']);
  assert.deepEqual(e.unsure, [1]);
});

test('a later rm, mv, truncate or in-place sed of the file means the body is not what stayed on disk', () => {
  for (const after of ['rm /repo/a.js', 'mv /repo/a.js /repo/b.js', 'sed -i s/x/y/ /repo/a.js', 'git checkout -- /repo/a.js', 'rm a.js']) {
    assert.deepEqual(w(`cat > /repo/a.js <<'EOF'\nx\nEOF\n${after}`), [], after);
  }
  // reading it, or touching another file, does not
  assert.equal(w("cat > /repo/a.js <<'EOF'\nx\nEOF\nsed -n 1p /repo/a.js").length, 1);
  assert.equal(w("cat > /repo/a.js <<'EOF'\nx\nEOF\nrm /repo/other.txt").length, 1);
  assert.equal(w("cat > /repo/a.js <<'EOF'\nx\nEOF\nchmod +x /repo/a.js").length, 1);
});

test('lead is true only when nothing before the write could have failed or been skipped', () => {
  assert.equal(scanShell("cat > /repo/a <<'EOF'\nx\nEOF", CWD, HOME).writes[0].lead, true);
  assert.equal(scanShell("A=/repo; cat > $A/a <<'EOF'\nx\nEOF", CWD, HOME).writes[0].lead, true);
  assert.equal(scanShell("cd /repo && cat > a <<'EOF'\nx\nEOF", CWD, HOME).writes[0].lead, false);
  assert.equal(scanShell("make build && cat > /repo/a <<'EOF'\nx\nEOF", CWD, HOME).writes[0].lead, false);
  assert.equal(scanShell("cat > /repo/a <<'EOF'\nx\nEOF\ncat > /repo/b <<'EOF'\ny\nEOF", CWD, HOME).writes[1].lead, false);
});

test('bringsInForeignContent: git commands that write text somebody else authored', () => {
  for (const c of ['git checkout main', 'git pull --rebase', 'git -C /x merge feature', 'git stash pop', 'git reset --hard HEAD~1', 'git restore src/a.js', 'git cherry-pick abc', 'git apply fix.patch', 'git clone u d', 'cd x && git rebase main && npm test', 'git -c core.x=1 checkout -b n']) {
    assert.equal(bringsInForeignContent(c), true, c);
  }
  for (const c of ['git status', 'git add -A && git commit -m "git pull later"', 'git log --oneline', 'git diff', 'echo "git checkout"', 'sed -i s/a/b/ f.js', "cat > a <<'EOF'\ngit checkout x\nEOF"]) {
    assert.equal(bringsInForeignContent(c), false, c);
  }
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
