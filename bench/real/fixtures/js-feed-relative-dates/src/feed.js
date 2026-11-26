'use strict';

const { formatDate, formatTime, toDate } = require('./dates');

const KIND_LABELS = {
  post: 'posted',
  comment: 'commented',
  like: 'liked',
  share: 'shared',
};

class FeedItem {
  constructor({ id, kind, actor, createdAt, body }) {
    this.id = id;
    this.kind = kind;
    this.actor = actor;
    this.createdAt = toDate(createdAt);
    this.body = body || '';
  }

  verb() {
    return KIND_LABELS[this.kind] || 'did something';
  }
}

function renderItem(item) {
  const when = `${formatDate(item.createdAt)} ${formatTime(item.createdAt)}`;
  const preview = item.body.length > 60 ? `${item.body.slice(0, 57)}...` : item.body;
  return `[${when}] ${item.actor} ${item.verb()}: ${preview}`.trimEnd();
}

function sortNewestFirst(items) {
  return [...items].sort((a, b) => b.createdAt - a.createdAt);
}

function groupByDay(items) {
  const groups = new Map();
  for (const item of items) {
    const key = formatDate(item.createdAt);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

function renderFeed(rawItems, options = {}) {
  const limit = options.limit ?? 50;
  const items = rawItems.map((raw) => (raw instanceof FeedItem ? raw : new FeedItem(raw)));
  const sorted = sortNewestFirst(items).slice(0, limit);
  const lines = [];
  for (const [day, dayItems] of groupByDay(sorted)) {
    lines.push(`== ${day} ==`);
    for (const item of dayItems) {
      lines.push(renderItem(item));
    }
  }
  if (lines.length === 0) {
    lines.push('Nothing here yet.');
  }
  return lines.join('\n');
}

function summarize(items) {
  const counts = {};
  for (const item of items) {
    counts[item.kind] = (counts[item.kind] || 0) + 1;
  }
  return counts;
}

function timestampsOf(items) {
  return items.map((item) => item.createdAt.toISOString());
}

module.exports = { FeedItem, renderFeed, renderItem, summarize, timestampsOf, groupByDay };
