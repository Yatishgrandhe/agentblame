// Deterministic PRNG, synthetic code-line generator and small text helpers
// used by the benchmark. Nothing here touches src/.

export function mulberry32(a) {
  return function next() {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
export const randInt = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

export function shuffle(rng, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const NOUNS = ['order', 'cart', 'invoice', 'record', 'session', 'token', 'cache', 'batch', 'entry', 'report', 'queue', 'metric', 'profile', 'ledger', 'widget', 'route'];
const VERBS = ['fetch', 'load', 'parse', 'build', 'render', 'compute', 'merge', 'filter', 'resolve', 'validate', 'format', 'flush', 'collect', 'sanitize', 'normalize', 'index'];
const PROPS = ['total', 'count', 'status', 'label', 'price', 'size', 'index', 'owner', 'region', 'score', 'limit', 'hint'];
const WORDS = ['refresh', 'stale', 'values', 'before', 'retry', 'after', 'timeout', 'skip', 'empty', 'rows', 'keep', 'cached', 'pending', 'apply', 'defaults', 'once', 'per', 'request', 'drop', 'legacy', 'fallback'];
const KEYWORDS = new Set(['const', 'let', 'return', 'if', 'for', 'function', 'def', 'is', 'None', 'in', 'of', 'else', 'and', 'the']);
const INDENTS = ['', '', '', '  ', '    '];
// Lines the attribution treats as trivial too (checked in the scenario tests, not assumed).
export const TRIVIAL = ['', '}', '});', '  }', '};', ']', ')', 'else {', 'return;', 'break;', '  });'];

const cap = (s) => s[0].toUpperCase() + s.slice(1);
const id = (r) => pick(r, NOUNS) + pick(r, ['', 'Ids', 'List', 'Map', 'Count']);
const words = (r, lo, hi) => Array.from({ length: randInt(r, lo, hi) }, () => pick(r, WORDS)).join(' ');

const TEMPLATES = [
  (r) => `function ${pick(r, VERBS)}${cap(pick(r, NOUNS))}(${id(r)}, ${id(r)}) {`,
  (r) => `const ${id(r)} = ${pick(r, VERBS)}${cap(pick(r, NOUNS))}(${id(r)}.${pick(r, PROPS)});`,
  (r) => `let ${id(r)} = ${id(r)}.${pick(r, PROPS)} || ${randInt(r, 2, 999)};`,
  (r) => `if (${id(r)}.${pick(r, PROPS)} > ${randInt(r, 2, 999)}) {`,
  (r) => `return ${id(r)}.${pick(r, PROPS)} * ${randInt(r, 2, 99)};`,
  (r) => `const ${id(r)} = { ${pick(r, PROPS)}: ${id(r)}, ${pick(r, PROPS)}: ${randInt(r, 2, 999)} };`,
  (r) => `// ${words(r, 4, 6)}`,
  (r) => `${id(r)}.${pick(r, PROPS)} = ${pick(r, VERBS)}${cap(pick(r, NOUNS))}(${id(r)});`,
  (r) => `for (const ${id(r)} of ${id(r)}.${pick(r, PROPS)}) {`,
  (r) => `def ${pick(r, VERBS)}_${pick(r, NOUNS)}(${id(r)}, ${id(r)}):`,
  (r) => `${id(r)} = ${pick(r, VERBS)}_${pick(r, NOUNS)}(${id(r)}, ${randInt(r, 2, 999)})`,
  (r) => `if ${id(r)}.${pick(r, PROPS)} is None:`,
  (r) => `return ${id(r)}[${randInt(r, 0, 9)}]`,
  (r) => `for ${id(r)} in ${id(r)}:`,
  (r) => `# ${words(r, 3, 5)}`,
  (r) => `const ${id(r)} = '${pick(r, WORDS)}-${pick(r, NOUNS)}';`,
];

function candidate(rng) {
  return pick(rng, INDENTS) + pick(rng, TEMPLATES)(rng);
}

/** A fresh, non-trivial-by-default code line (15-60 chars, unique within the repo). */
export function newCodeText(rng, used, allowTrivial = true) {
  if (allowTrivial && rng() < 0.15) return { text: pick(rng, TRIVIAL), trivial: true };
  for (let i = 0; i < 500; i++) {
    const text = candidate(rng);
    const key = text.trim();
    if (text.length < 15 || text.length > 60 || used.has(key)) continue;
    used.add(key);
    return { text, trivial: false };
  }
  throw new Error('line generator exhausted');
}

/** n generated lines with the given label (trivial lines get label 'trivial'). */
export function genBlock(rng, used, n, label, allowTrivial = true) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const g = newCodeText(rng, used, allowTrivial);
    out.push({ text: g.text, label: g.trivial ? 'trivial' : label });
  }
  return out;
}

function tri(s) {
  const p = `  ${s.toLowerCase()} `;
  const out = new Set();
  for (let i = 0; i < p.length - 2; i++) out.add(p.slice(i, i + 3));
  return out;
}

/** Harness-side dissimilarity check (own trigram Dice, not the tool's). */
export function dice(a, b) {
  const A = tri(a), B = tri(b);
  let x = 0;
  for (const g of A) if (B.has(g)) x++;
  return (2 * x) / (A.size + B.size);
}

/** A human full rewrite: a new line that shares little with the old one. */
export function rewriteText(rng, used, oldText) {
  for (let i = 0; i < 200; i++) {
    const text = candidate(rng);
    const key = text.trim();
    if (text.length < 15 || text.length > 60 || used.has(key)) continue;
    if (dice(text, oldText) >= 0.5) continue;
    used.add(key);
    return text;
  }
  throw new Error('rewrite generator exhausted');
}

/** A human light edit: rename one identifier or change one literal. */
export function lightEditText(rng, used, text) {
  const re = /\b[A-Za-z_][A-Za-z0-9_]{2,}\b|\b\d{1,3}\b/g;
  const matches = [...text.matchAll(re)].filter((m) => !KEYWORDS.has(m[0]));
  if (!matches.length) throw new Error(`no editable token in: ${text}`);
  for (let i = 0; i < 50; i++) {
    const m = pick(rng, matches);
    const isNum = /^\d+$/.test(m[0]);
    const repl = isNum ? String(randInt(rng, 2, 999)) : pick(rng, [...NOUNS, ...PROPS]);
    if (repl === m[0]) continue;
    const out = text.slice(0, m.index) + repl + text.slice(m.index + m[0].length);
    if (used.has(out.trim())) continue;
    used.add(out.trim());
    return out;
  }
  throw new Error(`could not light-edit: ${text}`);
}

/** Formatter pass: 2-space indent becomes 4-space, quote style swapped, semicolons toggled. */
export function formatText(text) {
  const indent = text.match(/^ */)[0].length;
  let t = ' '.repeat(indent * 2) + text.trim();
  if (t.trim().length === 0) return '';
  if (t.includes('"')) t = t.replace(/"/g, "'");
  else t = t.replace(/'/g, '"');
  const body = t.trim();
  if (/^(#|\/\/)/.test(body) || /[:{]$/.test(body)) return t;
  if (body.endsWith(';')) return t.slice(0, t.length - 1);
  if (/[)\w\]]$/.test(body)) return t + ';';
  return t;
}
