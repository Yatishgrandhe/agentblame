const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const dim = c('2'), bold = c('1'), cyan = c('36'), magenta = c('35'), yellow = c('33'), green = c('32'), gray = c('90');

export function who(r) {
  if (r.kind === 'agent' || r.kind === 'modified') {
    const m = shortModel(r.event.model) || r.event.source;
    return r.kind === 'agent' ? `AI ${m}` : `AI~ ${m}`;
  }
  if (r.kind === 'human') return r.blame?.uncommitted ? 'human (uncommitted)' : `human ${r.blame?.author || ''}`.trim();
  if (r.kind === 'unknown') return `? ${r.blame?.author || ''}`.trim();
  return '';
}

export function shortModel(m) {
  if (!m) return null;
  return m.replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/\[.*\]$/, '');
}

export function pad(s, n) {
  s = String(s ?? '');
  if (s.length > n) return s.slice(0, n - 1) + '…';
  return s + ' '.repeat(n - s.length);
}

export function pct(x) { return `${(x * 100).toFixed(1)}%`; }

export function date(ms) { return ms ? new Date(ms).toISOString().slice(0, 10) : '—'; }
