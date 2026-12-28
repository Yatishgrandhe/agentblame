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

// ---------------------------------------------------------------------------
// Helpers for the hard-case scenarios (bench/hard.js). Appended after the
// original generator so the S1-S10 random streams are untouched.
// ---------------------------------------------------------------------------

/** The harness's own idea of a line nobody can be credited for (fewer than 4 word characters). */
export const harnessTrivial = (text) => ((text.match(/[A-Za-z0-9_]/g) || []).length < 4);

const RESERVED = new Set([...KEYWORDS, 'null', 'true', 'false', 'new', 'from', 'import', 'export']);
const ident = (r) => pick(r, NOUNS) + pick(r, ['', 'Ids', 'List', 'Map', 'Count']);

/** A long call statement that does not fit in `lang`'s formatter width: >80 (js) or >88 (py). */
export function longCallText(rng, used, lang = 'js') {
  const [lo, hi] = lang === 'py' ? [92, 118] : [84, 112];
  for (let i = 0; i < 500; i++) {
    const head = lang === 'py'
      ? `${ident(rng)} = ${pick(rng, VERBS)}_${pick(rng, NOUNS)}(`
      : `const ${ident(rng)} = ${pick(rng, VERBS)}${cap(pick(rng, NOUNS))}(`;
    const tail = lang === 'py' ? ')' : ');';
    const args = [];
    let len = head.length + tail.length;
    while (len < lo && args.length < 8) {
      const a = pick(rng, [
        () => ident(rng),
        () => `${ident(rng)}.${pick(rng, PROPS)}`,
        () => (lang === 'py' ? `${pick(rng, PROPS)}='${pick(rng, WORDS)}'` : `'${pick(rng, WORDS)}-${pick(rng, NOUNS)}'`),
        () => String(randInt(rng, 2, 999)),
      ])();
      args.push(a);
      len += a.length + 2;
    }
    const text = head + args.join(', ') + tail;
    if (text.length < lo || text.length > hi || used.has(text.trim())) continue;
    used.add(text.trim());
    return text;
  }
  throw new Error('long call generator exhausted');
}

/** A medium call statement (56-76 chars) that a formatter with a wider limit keeps on one line. */
export function mediumCallText(rng, used, lang = 'js') {
  for (let i = 0; i < 500; i++) {
    const head = lang === 'py'
      ? `${ident(rng)} = ${pick(rng, VERBS)}_${pick(rng, NOUNS)}(`
      : `const ${ident(rng)} = ${pick(rng, VERBS)}${cap(pick(rng, NOUNS))}(`;
    const tail = lang === 'py' ? ')' : ');';
    const args = Array.from({ length: randInt(rng, 3, 4) }, () => pick(rng, [() => ident(rng), () => `${ident(rng)}.${pick(rng, PROPS)}`, () => String(randInt(rng, 2, 999))])());
    const text = head + args.join(', ') + tail;
    if (text.length < 56 || text.length > 76 || used.has(text.trim())) continue;
    used.add(text.trim());
    return text;
  }
  throw new Error('medium call generator exhausted');
}

export function importText(rng, used) {
  for (let i = 0; i < 500; i++) {
    const text = `import { ${ident(rng)}, ${ident(rng)} } from './${pick(rng, NOUNS)}/${pick(rng, VERBS)}.js';`;
    const key = text.match(/from '(.*)'/)[1];
    if (used.has(`import:${key}`) || used.has(text)) continue;
    used.add(`import:${key}`);
    used.add(text);
    return text;
  }
  throw new Error('import generator exhausted');
}

/** A one-line object literal with three properties. */
export function objectText(rng, used) {
  for (let i = 0; i < 500; i++) {
    const props = [...PROPS].sort(() => rng() - 0.5).slice(0, 3);
    const text = `const ${ident(rng)} = { ${props[0]}: ${ident(rng)}, ${props[1]}: ${randInt(rng, 2, 999)}, ${props[2]}: '${pick(rng, WORDS)}' };`;
    if (text.length > 80 || used.has(text.trim())) continue;
    used.add(text.trim());
    return text;
  }
  throw new Error('object generator exhausted');
}

/** Identifiers in a text that a person could plausibly rename. */
export function identifiersIn(text) {
  return [...text.matchAll(/\b[A-Za-z_][A-Za-z0-9_]{3,}\b/g)].map((m) => m[0]).filter((w) => !RESERVED.has(w));
}

export const renameWord = (text, from, to) => text.replace(new RegExp(`\\b${from}\\b`, 'g'), to);

/** k successive light edits (one identifier or literal each), so the line drifts further from the original. */
export function multiEditText(rng, used, text, k) {
  let t = text;
  for (let i = 0; i < k; i++) t = lightEditText(rng, used, t);
  return t;
}

// Realistic one-purpose human edits. Each returns the new text or null when the line has no such shape.
export function conditionEdit(text) {
  const m = text.match(/^(\s*if \(.*?) ([<>]) (\d+)(\) \{)$/);
  if (!m) return null;
  return `${m[1]} ${m[2]}= ${Number(m[3]) + 1}${m[4]}`;
}
export function addArgumentEdit(text) {
  const m = text.match(/^(.*\w\(.*\w)(\);)$/);
  if (!m) return null;
  return `${m[1]}, options${m[2]}`;
}
export function extendStringEdit(text) {
  let m = text.match(/^(.*'[a-z]+-[a-z]+)(';)$/);
  if (m) return `${m[1]}-cached${m[2]}`;
  m = text.match(/^(\s*\/\/ .*)$/);
  return m ? `${m[1]} and keep it` : null;
}
/** Break `lhs = rhs;` after the equals sign. Returns two texts or null. */
export function splitLineEdit(text) {
  const m = text.match(/^(\s*)(const \w+ =) (.+;)$/);
  return m ? [`${m[1]}${m[2]}`, `${m[1]}  ${m[3]}`] : null;
}

/** A line that is a deliberate variation of `text` for look-alike scenarios (one token changed). */
export const variantText = (rng, used, text) => lightEditText(rng, used, text);

/** A rewrite that stays moderately close to the old line: trigram Dice in [lo, hi). */
export function similarRewriteText(rng, used, oldText, lo = 0.5, hi = 0.72) {
  for (let i = 0; i < 60; i++) {
    let t;
    try { t = multiEditText(rng, new Set(used), oldText, randInt(rng, 2, 3)); } catch { return null; }
    const d = dice(t, oldText);
    if (d >= lo && d < hi && !used.has(t.trim())) { used.add(t.trim()); return t; }
  }
  return null;
}
