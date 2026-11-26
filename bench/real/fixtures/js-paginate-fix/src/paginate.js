'use strict';

/**
 * Split a list into pages. Pages are 1-based.
 * Returns { items, page, pageSize, totalPages, hasNext }.
 */
function paginate(items, pageSize = 20, page = 1) {
  if (!Array.isArray(items)) {
    throw new TypeError('items must be an array');
  }
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError('pageSize must be a positive integer');
  }
  const totalPages = totalPagesFor(items.length, pageSize);
  const current = Math.min(Math.max(1, page), Math.max(1, totalPages));
  const start = (current - 1) * pageSize;
  const end = start + pageSize - 1;
  const slice = items.slice(start, end);
  return {
    items: slice,
    page: current,
    pageSize,
    totalPages,
    hasNext: current < totalPages,
  };
}

function totalPagesFor(count, pageSize) {
  if (count === 0) return 0;
  return Math.ceil(count / pageSize);
}

/** Yield every page in order. Useful for batch jobs. */
function* eachPage(items, pageSize) {
  const total = totalPagesFor(items.length, pageSize);
  for (let p = 1; p <= total; p++) {
    yield paginate(items, pageSize, p);
  }
}

/** Map an array of pages to a flat array of their items. */
function flatten(pages) {
  const out = [];
  for (const p of pages) {
    out.push(...p.items);
  }
  return out;
}

function pageOffsets(count, pageSize) {
  const offsets = [];
  for (let start = 0; start < count; start += pageSize) {
    offsets.push(start);
  }
  return offsets;
}

module.exports = { paginate, eachPage, flatten, totalPagesFor, pageOffsets };
