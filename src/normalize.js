import { createHash } from 'node:crypto';

/**
 * Normalization is what lets attribution survive formatters (prettier, black,
 * gofmt): indentation, whitespace runs, quote style, trailing commas and
 * semicolons are ignored. Two lines that differ only in those ways are the
 * "same" line for attribution purposes.
 */
export function normalizeLine(line) {
  return line
    .replace(/\r$/, '')
    .trim()
    .replace(/[;,]+$/, '')
    .replace(/["'`]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/\s*([(){}\[\]:=<>+\-*/,.])\s*/g, '$1');
}

/**
 * For matching a statement that a formatter wrapped or joined. Works from the raw line, not
 * normalizeLine: that drops a trailing comma, and a joined statement needs its argument
 * separators. Commas stay, quotes are unified, and whitespace and semicolons go.
 */
export function compact(text) {
  return String(text).replace(/\r/g, '').replace(/['`]/g, '"').replace(/[\s;]+/g, '');
}

/**
 * The comma a formatter adds after the last argument is not part of the statement, so a
 * joined line and the one-line original compare equal once those commas are dropped.
 */
export function canonical(joined) {
  return joined.replace(/,(?=[)\]}])/g, '');
}

export function hash(s) {
  return createHash('sha1').update(s).digest('hex').slice(0, 16);
}

/**
 * Lines too generic to attribute to anyone: braces, blank lines, `else {`,
 * `return;`, import-free one-word lines. Counting these would inflate
 * "% written by agents" and create false matches.
 */
export function isTrivial(line) {
  const n = normalizeLine(line);
  if (n.length === 0) return true;
  const alnum = n.replace(/[^A-Za-z0-9_]/g, '');
  if (alnum.length < 4) return true;
  if (/^(else|try|finally|do|return|break|continue|pass|end|fi|done|default)\b.{0,3}$/.test(n)) return true;
  if (/^(\/\/|#|\*|\/\*|\*\/|<!--|-->)\s*$/.test(n)) return true;
  return false;
}

/** Character-trigram Dice similarity in [0,1]; used for "agent-written, human-modified". */
export function similarity(a, b) {
  const A = trigrams(normalizeLine(a));
  const B = trigrams(normalizeLine(b));
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return (2 * inter) / (A.size + B.size);
}

export function trigrams(s) {
  const out = new Set();
  const p = `  ${s} `;
  for (let i = 0; i < p.length - 2; i++) out.add(p.slice(i, i + 3));
  return out;
}

export function splitLines(text) {
  if (text == null) return [];
  const lines = String(text).split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}
