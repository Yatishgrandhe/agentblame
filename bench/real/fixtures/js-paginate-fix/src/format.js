'use strict';

function formatPageLabel(page, totalPages) {
  if (totalPages === 0) return 'No results';
  return `Page ${page} of ${totalPages}`;
}

function formatRange(result) {
  if (result.items.length === 0) return '0 items';
  const start = (result.page - 1) * result.pageSize + 1;
  const end = start + result.items.length - 1;
  return `${start}-${end}`;
}

function formatCount(n, noun) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function formatSummary(result, noun = 'item') {
  return `${formatPageLabel(result.page, result.totalPages)}, showing ${formatCount(
    result.items.length,
    noun,
  )} (${formatRange(result)})`;
}

module.exports = { formatPageLabel, formatRange, formatCount, formatSummary };

/** Build a "?page=N&size=M" query string for links. */
function formatQuery(page, pageSize, extra = {}) {
  const params = new URLSearchParams({ page: String(page), size: String(pageSize) });
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null) params.set(k, String(v));
  }
  return `?${params.toString()}`;
}

/** Human-readable total, e.g. "1,234 items". */
function formatTotal(n, noun = 'item') {
  return `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;
}

/** Previous/next labels for pager controls; null where there is no such page. */
function pagerLabels(result) {
  return {
    prev: result.page > 1 ? `Page ${result.page - 1}` : null,
    next: result.hasNext ? `Page ${result.page + 1}` : null,
  };
}

module.exports.formatQuery = formatQuery;
module.exports.formatTotal = formatTotal;
module.exports.pagerLabels = pagerLabels;
