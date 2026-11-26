'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { paginate, eachPage, flatten, totalPagesFor } = require('../src/paginate');

const ITEMS = Array.from({ length: 10 }, (_, i) => i + 1);

test('first page returns pageSize items', () => {
  const res = paginate(ITEMS, 3, 1);
  assert.deepEqual(res.items, [1, 2, 3]);
  assert.equal(res.totalPages, 4);
  assert.equal(res.hasNext, true);
});

test('totalPagesFor handles empty input', () => {
  assert.equal(totalPagesFor(0, 5), 0);
  assert.equal(totalPagesFor(10, 5), 2);
});

test('page past the end is clamped to the last page', () => {
  const res = paginate(ITEMS, 4, 99);
  assert.equal(res.page, 3);
  assert.equal(res.hasNext, false);
});

test('eachPage visits every item exactly once', () => {
  const pages = [...eachPage(ITEMS, 4)];
  assert.deepEqual(flatten(pages), ITEMS);
});

test('invalid pageSize throws', () => {
  assert.throws(() => paginate(ITEMS, 0, 1), RangeError);
});

test('non-array input throws', () => {
  assert.throws(() => paginate('abc', 2, 1), TypeError);
});
