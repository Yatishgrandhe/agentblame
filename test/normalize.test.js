import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash, isTrivial, normalizeLine, similarity, splitLines } from '../src/normalize.js';

test('normalizeLine ignores indentation, trailing commas, quote style and spacing', () => {
  assert.equal(normalizeLine("  const a = 'x',"), normalizeLine('const a = "x"'));
  assert.equal(normalizeLine("  const a = 'x',"), 'const a="x"');
});

test('normalizeLine ignores trailing semicolons and CRLF endings', () => {
  assert.equal(normalizeLine('return total;\r'), normalizeLine('return total'));
});

test('hash is stable for equal normalized lines', () => {
  assert.equal(hash(normalizeLine('  foo(1);')), hash(normalizeLine('foo( 1 )')));
});

test('isTrivial flags braces, blanks and bare keywords', () => {
  for (const l of ['}', '', '  ', 'else {', '});', '// ', '*/']) assert.equal(isTrivial(l), true, JSON.stringify(l));
});

test('isTrivial keeps real code', () => {
  for (const l of ['const total = computeTotal(items);', 'if (user.isAdmin) {', 'return computeTotal(items);']) {
    assert.equal(isTrivial(l), false, l);
  }
});

test('similarity is high for a renamed identifier', () => {
  const s = similarity('const totalPrice = computeTotal(items);', 'const totalCost = computeTotal(items);');
  assert.ok(s > 0.72, `similarity ${s}`);
});

test('similarity is low for unrelated lines', () => {
  const s = similarity('const totalPrice = computeTotal(items);', 'await fs.writeFile(outPath, html);');
  assert.ok(s < 0.4, `similarity ${s}`);
});

test('splitLines drops only the final empty line', () => {
  assert.deepEqual(splitLines('a\nb\n'), ['a', 'b']);
  assert.deepEqual(splitLines('a\n\nb'), ['a', '', 'b']);
  assert.deepEqual(splitLines(null), []);
});
