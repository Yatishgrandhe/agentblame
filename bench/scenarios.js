// The ten benchmark scenarios. Each one builds a git history through BenchRepo
// and leaves ground-truth labels on every file line in repo.files.

import { genBlock, lightEditText, rewriteText, formatText, randInt, shuffle } from './gen.js';
import { BASE, at } from './repo.js';

const nonTrivialIdx = (lines) => lines.map((l, i) => i).filter((i) => lines[i].label !== 'trivial');

function humanFile(repo, rel, lines, ts, msg) {
  repo.human(rel, lines, ts);
  repo.commit(msg, ts);
}

export const SCENARIOS = [
  {
    id: 'S1',
    name: 'New file',
    description: 'An agent writes a new 40 to 120 line file in one session. Nothing is edited afterward.',
    run(repo, rng) {
      const sid = repo.sessionId('s1');
      repo.prompt(sid, 'Add a helper module for the reporting page', at(0));
      const lines = genBlock(rng, repo.used, randInt(rng, 40, 120), 'agent');
      repo.edit(sid, 'src/reporting/helpers.js', lines, { ts: at(1) });
      repo.commit('agent: add reporting helpers', at(2));
    },
  },

  {
    id: 'S2',
    name: 'Edit inside human code',
    description: 'A person wrote the file two days before the session. The agent then replaces or inserts 3 to 12 lines in two or three places.',
    run(repo, rng) {
      const rel = 'src/checkout/cart.js';
      const base = genBlock(rng, repo.used, randInt(rng, 60, 120), 'human');
      humanFile(repo, rel, base, BASE, 'initial cart code');

      const sid = repo.sessionId('s2');
      repo.prompt(sid, 'Add coupon handling and tidy up the totals', at(0));
      let cur = base;
      const places = randInt(rng, 2, 3);
      for (let k = 0; k < places; k++) {
        const r = randInt(rng, 3, 12);
        let next;
        if (rng() < 0.5) {
          const p = randInt(rng, 0, cur.length - r);
          next = [...cur.slice(0, p), ...genBlock(rng, repo.used, r, 'agent'), ...cur.slice(p + r)];
        } else {
          const p = randInt(rng, 0, cur.length);
          next = [...cur.slice(0, p), ...genBlock(rng, repo.used, r, 'agent'), ...cur.slice(p)];
        }
        repo.edit(sid, rel, next, { ts: at(1 + 2 * k), tool: 'Edit' });
        cur = next;
      }
      repo.commit('agent: coupon handling', at(10));
    },
  },

  {
    id: 'S3',
    name: 'Whole-file rewrite',
    description: 'The agent rewrites a person\'s file with a single Write call, changing about 30% of its non-blank lines. The transcript has the full structured diff.',
    run(repo, rng) {
      rewrite(repo, rng, false);
    },
  },

  {
    id: 'S4',
    name: 'Old transcript format',
    description: 'Same as the whole-file rewrite, but the transcript has no structured diff, so attribution must use the tool input and git history.',
    run(repo, rng) {
      rewrite(repo, rng, true);
    },
  },

  {
    id: 'S5',
    name: 'Human edits after the agent',
    description: 'The agent writes a file. A person then lightly edits 30% of those lines and fully rewrites 10% of them.',
    run(repo, rng) {
      const rel = 'src/pricing/rules.js';
      const sid = repo.sessionId('s5');
      repo.prompt(sid, 'Write the pricing rules module', at(0));
      const lines = genBlock(rng, repo.used, randInt(rng, 40, 120), 'agent');
      repo.edit(sid, rel, lines, { ts: at(1) });
      repo.commit('agent: pricing rules', at(2));

      const idx = shuffle(rng, nonTrivialIdx(lines));
      const nLight = Math.round(0.3 * idx.length);
      const nRewrite = Math.round(0.1 * idx.length);
      const light = new Set(idx.slice(0, nLight));
      const rewritten = new Set(idx.slice(nLight, nLight + nRewrite));
      const next = lines.map((l, i) => {
        if (light.has(i)) return { text: lightEditText(rng, repo.used, l.text), label: 'modified' };
        if (rewritten.has(i)) return { text: rewriteText(rng, repo.used, l.text), label: 'human' };
        return l;
      });
      humanFile(repo, rel, next, at(60), 'human tweaks to pricing rules');
    },
  },

  {
    id: 'S6',
    name: 'Formatter run',
    description: 'The agent writes a file. Then a formatter re-indents it, swaps quote styles and toggles semicolons on every line. Formatting alone does not change who wrote a line.',
    run(repo, rng) {
      const rel = 'src/ui/panel.js';
      const sid = repo.sessionId('s6');
      repo.prompt(sid, 'Build the side panel component', at(0));
      const lines = genBlock(rng, repo.used, randInt(rng, 40, 120), 'agent');
      repo.edit(sid, rel, lines, { ts: at(1) });
      repo.commit('agent: side panel', at(2));

      const formatted = lines.map((l) => ({ text: formatText(l.text), label: l.label }));
      humanFile(repo, rel, formatted, at(30), 'chore: run formatter');
    },
  },

  {
    id: 'S7',
    name: 'Squashed history',
    description: 'Three agent sessions make three commits. The history is then squashed into one commit dated later. A two-day-old human base file is included.',
    run(repo, rng) {
      const base = 'src/common/base.js';
      humanFile(repo, base, genBlock(rng, repo.used, randInt(rng, 20, 30), 'human'), BASE, 'base utilities');
      const baseSha = repo.head();

      const s1 = repo.sessionId('s7');
      repo.prompt(s1, 'Create the routes for the API', at(0));
      const routes = genBlock(rng, repo.used, randInt(rng, 40, 60), 'agent');
      repo.edit(s1, 'src/api/routes.js', routes, { ts: at(1) });
      repo.commit('agent session 1', at(2));

      const s2 = repo.sessionId('s7');
      repo.prompt(s2, 'Add the request handlers', at(10));
      repo.edit(s2, 'src/api/handlers.js', genBlock(rng, repo.used, randInt(rng, 30, 50), 'agent'), { ts: at(11) });
      repo.commit('agent session 2', at(12));

      const s3 = repo.sessionId('s7');
      repo.prompt(s3, 'Add schema checks and extend the routes', at(20));
      const extra = genBlock(rng, repo.used, randInt(rng, 3, 8), 'agent');
      const mid = randInt(rng, 5, routes.length - 5);
      repo.edit(s3, 'src/api/routes.js', [...routes.slice(0, mid), ...extra, ...routes.slice(mid)], { ts: at(21), tool: 'Edit' });
      repo.edit(s3, 'src/api/schema.js', genBlock(rng, repo.used, randInt(rng, 30, 50), 'agent'), { ts: at(22) });
      repo.commit('agent session 3', at(23));

      repo.softReset(baseSha);
      repo.commit('feat: API work (squashed)', at(60));
    },
  },

  {
    id: 'S8',
    name: 'Moved code',
    description: 'The agent writes a file. A person moves an 8 to 15 line block into a new file and adds a few lines of their own. The moved lines keep their original author.',
    run(repo, rng) {
      const rel = 'src/parser/tokens.js';
      const sid = repo.sessionId('s8');
      repo.prompt(sid, 'Write the tokenizer', at(0));
      const cur = genBlock(rng, repo.used, randInt(rng, 60, 120), 'agent');
      repo.edit(sid, rel, cur, { ts: at(1) });
      repo.commit('agent: tokenizer', at(2));

      const L = randInt(rng, 8, 15);
      const s = randInt(rng, 10, cur.length - L - 10);
      const block = cur.slice(s, s + L);
      const rest = [...cur.slice(0, s), ...cur.slice(s + L)];
      const moved = [
        ...genBlock(rng, repo.used, randInt(rng, 3, 6), 'human'),
        ...block,
        ...genBlock(rng, repo.used, randInt(rng, 3, 6), 'human'),
      ];
      repo.human('src/parser/token-utils.js', moved, at(60));
      repo.human(rel, rest, at(60));
      repo.commit('move helpers out of tokenizer', at(61));
    },
  },

  {
    id: 'S9',
    name: 'Look-alike lines',
    description: 'Human files written before the session contain lines identical to lines the agent later writes in a different file, plus common lines such as return result. Human lines must stay human.',
    run(repo, rng) {
      const shared = genBlock(rng, repo.used, 10, 'human', false);
      const RR = 'return result;';
      const h1 = genBlock(rng, repo.used, randInt(rng, 40, 50), 'human');
      for (const l of shared) h1.splice(randInt(rng, 0, h1.length), 0, { ...l });
      for (let i = 0; i < 3; i++) h1.splice(randInt(rng, 0, h1.length), 0, { text: RR, label: 'human' });
      const h2 = genBlock(rng, repo.used, 30, 'human');
      for (let i = 0; i < 2; i++) h2.splice(randInt(rng, 0, h2.length), 0, { text: RR, label: 'human' });
      repo.human('src/legacy/helpers.js', h1, BASE);
      repo.human('src/legacy/utils.js', h2, BASE);
      repo.commit('legacy helpers', BASE);

      const sid = repo.sessionId('s9');
      repo.prompt(sid, 'Write the new reporting module', at(0));
      const a = genBlock(rng, repo.used, randInt(rng, 60, 100), 'agent');
      for (const l of shared) a.splice(randInt(rng, 0, a.length), 0, { text: l.text, label: 'agent' });
      for (let i = 0; i < 2; i++) a.splice(randInt(rng, 0, a.length), 0, { text: RR, label: 'agent' });
      repo.edit(sid, 'src/feature/new-module.js', a, { ts: at(1) });
      repo.commit('agent: new module', at(2));
    },
  },

  {
    id: 'S10',
    name: 'Shell-created file',
    description: 'The agent creates a new 40 to 120 line file with a Bash heredoc (`cat > path <<\'EOF\'`) instead of the Write tool. The tool result is a plain success with no structured diff, so the file has to be found from the command text. Nothing is edited afterward.',
    run(repo, rng) {
      const sid = repo.sessionId('s10');
      repo.prompt(sid, 'Create the export helpers through the shell', at(0));
      const lines = genBlock(rng, repo.used, randInt(rng, 40, 120), 'agent');
      repo.bashHeredoc(sid, 'src/export/helpers.js', lines, { ts: at(1) });
      repo.commit('agent: add export helpers', at(2));
    },
  },
];

function rewrite(repo, rng, legacy) {
  const rel = 'src/inventory/stock.js';
  const base = genBlock(rng, repo.used, randInt(rng, 60, 120), 'human');
  humanFile(repo, rel, base, BASE, 'initial stock code');

  const sid = repo.sessionId(legacy ? 's4' : 's3');
  repo.prompt(sid, 'Rewrite the stock module to use the new unit model', at(0));
  const idx = nonTrivialIdx(base);
  const k = Math.round(0.3 * idx.length);
  const chosen = new Set(shuffle(rng, idx).slice(0, k));
  const next = base.map((l, i) => (chosen.has(i) ? { text: rewriteText(rng, repo.used, l.text), label: 'agent' } : l));
  repo.edit(sid, rel, next, { ts: at(1), tool: 'Write', legacy });
  repo.commit('agent: rewrite stock module', at(2));
}
