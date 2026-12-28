#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { repoRoot } from '../src/git.js';
import { loadContext } from '../src/attribute.js';
import { cmdBlame, cmdWhy } from '../src/commands/blame.js';
import { cmdStats } from '../src/commands/stats.js';
import { cmdMap } from '../src/commands/map.js';
import { cmdNotes } from '../src/commands/notes.js';
import { cmdPr } from '../src/commands/pr.js';

const HELP = `agentblame — git blame, but for AI

Usage:
  agentblame <file>[:<line>[-<end>]]   blame a file (AI vs human, per line)
  agentblame why <file>:<line>         the prompt, session and model behind one line
  agentblame stats [paths…]            how much of this repo agents wrote, and which prompts
  agentblame map [-o file.html]        self-contained HTML provenance map
  agentblame notes [<rev-range>]       store provenance in git notes (refs/notes/agentblame), without prompts
  agentblame pr <base>[..<head>]       attribution for the lines a PR adds (head defaults to HEAD)

Options:
  --json             machine-readable output
  --markdown         pr: a GitHub PR comment body
  --fail-under-attributed PCT
                     pr: exit 1 unless PCT% of added lines have known provenance
  --prompts          notes: store redacted prompt text. Prompts are not stored in notes unless you pass --prompts, because notes are pushed with the repo.
  --no-prompts       omit prompt text (map / pr / json)
  --no-claude        ignore Claude Code transcripts (~/.claude/projects)
  --no-codex         ignore Codex transcripts ($CODEX_HOME/sessions, default ~/.codex/sessions)
  --no-opencode      ignore the OpenCode log (~/.local/share/opencode/opencode.db)
  --no-notes         ignore refs/notes/agentblame
  --claude-dir DIR   transcripts location (default ~/.claude/projects)
  --deep             scan every Claude project dir, not only those that can touch this repo (slow)
  --no-cache         don't read or write the parsed-transcript cache (~/.cache/agentblame)
  --codex-dir DIR    Codex sessions location (default $CODEX_HOME/sessions or ~/.codex/sessions)
  --opencode-db FILE OpenCode log location (default ~/.local/share/opencode/opencode.db)
  --top N            rows in stats tables (default 5)
  -o, --out FILE     output path for map
  -h, --help         show this help

Everything runs locally. Nothing is uploaded.`;

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => argv[++i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--no-prompts') opts.noPrompts = true;
    else if (a === '--prompts') opts.prompts = true;
    else if (a === '--no-claude') opts.claude = false;
    else if (a === '--no-codex') opts.codex = false;
    else if (a === '--no-opencode') opts.opencode = false;
    else if (a === '--no-notes') opts.notes = false;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--deep') opts.deep = true;
    else if (a === '--no-cache') opts.cache = false;
    else if (a === '--claude-dir') opts.claudeDir = val();
    else if (a === '--codex-dir') opts.codexDir = val();
    else if (a === '--opencode-db') opts.opencodeDb = val();
    else if (a === '--top') opts.top = Number(val());
    else if (a === '--markdown') opts.markdown = true;
    else if (a === '--fail-under-attributed') opts.failUnder = Number(val());
    else if (a === '-o' || a === '--out') opts.out = val();
    else if (a === '--version' || a === '-v') opts.version = true;
    else opts._.push(a);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.version) {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(pkg.version);
    return;
  }
  if (opts.help || opts._.length === 0) { console.log(HELP); return; }

  const root = repoRoot(process.cwd());
  if (!root) fail('not inside a git repository');
  const [cmd, ...rest] = opts._;

  const ctx = () => {
    const t = Date.now();
    const c = loadContext(root, opts);
    if (!opts.json) process.stderr.write(`\x1b[2m${c.events.length} agent edits loaded from transcripts in ${Date.now() - t}ms\x1b[0m\n`);
    return c;
  };
  const relOf = (p) => {
    const abs = resolve(process.cwd(), p);
    let real = abs;
    try { real = realpathSync(abs); } catch {}
    return relative(root, real);
  };

  switch (cmd) {
    case 'stats': return cmdStats(ctx(), rest.map(relOf), opts);
    case 'map': return cmdMap(ctx(), opts);
    case 'notes': return cmdNotes(ctx(), rest[0], opts);
    case 'pr': {
      if (!rest[0]) fail('usage: agentblame pr <base>[..<head>]');
      if (opts.failUnder !== undefined && !(opts.failUnder >= 0 && opts.failUnder <= 100)) fail('--fail-under-attributed takes a percentage from 0 to 100');
      return cmdPr(ctx(), rest[0], opts);
    }
    case 'why': {
      const t = parseTarget(rest[0]);
      if (!t?.start) fail('usage: agentblame why <file>:<line>');
      return cmdWhy(ctx(), relOf(t.file), t.start, opts);
    }
    case 'blame': {
      const t = parseTarget(rest[0]);
      if (!t) fail('usage: agentblame blame <file>[:line]');
      return cmdBlame(ctx(), relOf(t.file), t, opts);
    }
    default: {
      const t = parseTarget(cmd);
      return cmdBlame(ctx(), relOf(t.file), t, opts);
    }
  }
}

function parseTarget(s) {
  if (!s) return null;
  const m = s.match(/^(.*?):(\d+)(?:-(\d+))?$/);
  if (!m) return { file: s };
  return { file: m[1], start: Number(m[2]), end: Number(m[3] || m[2]) };
}

function fail(msg) {
  console.error(`agentblame: ${msg}`);
  process.exit(1);
}

main().catch((e) => fail(e.stack || e.message));
