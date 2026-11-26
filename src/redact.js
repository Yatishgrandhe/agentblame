// Prompts can contain secrets and personal data. Anything that leaves the
// terminal (HTML map, git notes, --json) goes through redact() first.
// Home directories run first. Otherwise the blob rule below sees a long
// absolute path as one run of base64-looking characters and hides the
// readable path segments.
const HOME_PATTERNS = [
  [/\b([A-Za-z]:[\\/]Users[\\/])[^\\/\s]+/gi, '$1[user]'],
  [/\/(Users|home)\/[^/\s]+/g, '/$1/[user]'],
];

// Order matters. The quoted "key": "value" rule must run before the unquoted
// key=value rule, so a quoted value containing spaces is replaced in full.
// The unquoted rule skips values the quoted rule already replaced.
const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[private-key]'],
  [/\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{10,}\b/g, '[api-key]'],
  [/\bnpm_[A-Za-z0-9]{30,}\b/g, '[npm-token]'],
  [/\bglpat-[A-Za-z0-9_-]{20,}\b/g, '[gitlab-token]'],
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g, '[api-key]'],
  [/\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, '[api-key]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[github-token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[github-token]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, '[slack-token]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[aws-key]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[google-key]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[jwt]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/g, '$1 [redacted]'],
  [/(["']?(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)["']?\s*[:=]\s*)(["'])[^"']{4,}\2/gi, '$1$2[redacted]$2'],
  [/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '[email]'],
  [/(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*(?!["']?\[redacted\])\S+/gi, '$1=[redacted]'],
  [/\b[A-Fa-f0-9]{40,}\b/g, '[hex]'],
  [/(?<![\w/])[A-Za-z0-9+/]{48,}={0,2}/g, (m) => (looksLikeBlob(m) ? '[blob]' : m)],
];

// A secret-looking run (48+ characters, already matched by the rule above)
// has a digit and at least one letter, and does not read as a path (a
// "/segment/" with lowercase words).
function looksLikeBlob(m) {
  if (/\/[a-z]{2,}\//.test(m)) return false;
  return /\d/.test(m) && /[A-Za-z]/.test(m);
}

export function redact(s) {
  if (!s) return s;
  let out = String(s);
  for (const [re, rep] of HOME_PATTERNS) out = out.replace(re, rep);
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

export function truncate(s, n = 280) {
  if (!s) return s;
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}
