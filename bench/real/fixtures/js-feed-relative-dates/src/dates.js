'use strict';

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

function pad(n) {
  return String(n).padStart(2, '0');
}

/** YYYY-MM-DD in local time. */
function formatDate(date) {
  const d = toDate(date);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** HH:MM in local time. */
function formatTime(date) {
  const d = toDate(date);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function startOfDay(date) {
  const d = toDate(date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function isSameDay(a, b) {
  return startOfDay(a).getTime() === startOfDay(b).getTime();
}

function addDays(date, n) {
  const d = toDate(date);
  return new Date(d.getTime() + n * MS_PER_DAY);
}

function toDate(value) {
  if (value instanceof Date) return value;
  if (typeof value === 'number') return new Date(value);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new TypeError(`not a date: ${value}`);
  }
  return parsed;
}

function daysBetween(a, b) {
  const ms = startOfDay(b).getTime() - startOfDay(a).getTime();
  return Math.round(ms / MS_PER_DAY);
}

module.exports = {
  formatDate,
  formatTime,
  startOfDay,
  isSameDay,
  addDays,
  daysBetween,
  toDate,
  MS_PER_MINUTE,
  MS_PER_HOUR,
  MS_PER_DAY,
};
