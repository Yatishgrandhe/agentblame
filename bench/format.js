// A small deterministic formatter for the benchmark, in the spirit of prettier
// (JS, width 80) and black (Python, width 88). It handles exactly the shapes the
// generator emits: one call statement per line, one-line object literals, import
// lines. It has no dependency and no options beyond the width.

/** Split `s` at top-level commas (outside quotes and brackets). */
function splitTopLevel(s) {
  const out = [];
  let depth = 0, quote = null, cur = '';
  for (const ch of s) {
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** `indent head( a, b )tail` for a single-line call statement, or null. */
function callParts(text) {
  const indent = text.match(/^ */)[0];
  const body = text.trim();
  const open = body.indexOf('(');
  if (open < 0) return null;
  let depth = 0, close = -1, quote = null;
  for (let i = open; i < body.length; i++) {
    const ch = body[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '(') depth++;
    if (ch === ')' && --depth === 0) { close = i; break; }
  }
  if (close < 0 || !/^;?$/.test(body.slice(close + 1))) return null;
  return { indent, head: body.slice(0, open + 1), args: splitTopLevel(body.slice(open + 1, close)), tail: body.slice(close) };
}

/** Prettier style: when the line is too long, one argument per line with a trailing comma. */
export function prettierWrap(text, width = 80) {
  if (text.length <= width) return [text];
  const p = callParts(text);
  if (!p || p.args.length < 2) return [text];
  return [p.indent + p.head, ...p.args.map((a) => `${p.indent}  ${a},`), p.indent + p.tail];
}

/** Black style: arguments on one indented line if they fit, otherwise one per line. */
export function blackWrap(text, width = 88) {
  if (text.length <= width) return [text];
  const p = callParts(text);
  if (!p || p.args.length < 2) return [text];
  const inner = p.args.join(', ');
  if (p.indent.length + 4 + inner.length <= width) return [p.indent + p.head, `${p.indent}    ${inner}`, p.indent + p.tail];
  return [p.indent + p.head, ...p.args.map((a) => `${p.indent}    ${a},`), p.indent + p.tail];
}

/** Inverse of the two wrappers: re-join a wrapped call into one line. */
export function joinWrapped(lines) {
  const first = lines[0];
  const indent = first.match(/^ */)[0];
  const inner = lines.slice(1, -1).map((l) => l.trim().replace(/,$/, '')).join(', ');
  return `${first}${inner}${lines[lines.length - 1].trim()}`.replace(/^ */, indent);
}

/** Sort consecutive `import ... from '<path>'` lines by module path, the way an import-sort rule does. */
export function sortImports(texts) {
  const key = (t) => (t.match(/from '(.*)'/) || [, t])[1];
  return texts.slice().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** `const x = { a: 1, b: 2 };` becomes one property per line. Returns null for other shapes. */
export function expandObject(text) {
  const m = text.match(/^(\s*)(.*=\s*)\{ (.*) \}(;?)$/);
  if (!m) return null;
  return [`${m[1]}${m[2]}{`, ...splitTopLevel(m[3]).map((p) => `${m[1]}  ${p},`), `${m[1]}}${m[4]}`];
}
