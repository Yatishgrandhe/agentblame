// Hard-case scenarios S11 and up. They are appended after S1-S10, so those keep
// their ids, seeds and numbers.
//
// Ground-truth rules (the README states the first two; the rest follow from them):
//   - A line an agent wrote and nobody changed is `agent`, whichever file or position it ends up in.
//   - A light edit of an agent line (one identifier or literal; or several edits that leave
//     trigram Dice >= 0.5, measured by the harness) is `modified`.
//   - Reformatting keeps the author: wrapping, joining, splitting, sorting and re-indenting
//     do not change who wrote a line. Lines a formatter creates that are only punctuation are trivial.
//   - A line a person wrote, or rewrote so that Dice < 0.5, is `human`, even when an agent
//     later wrote something similar.
//   - A line an agent wrote is `agent` and carries the session that last wrote that text.
// Truth lines carry an optional `tag` (the reason) and, for agent lines, `session`.
// Debatable rules are marked "Debatable" in the description.

import {
  genBlock, lightEditText, rewriteText, randInt, pick, shuffle, dice, newCodeText, harnessTrivial,
  longCallText, mediumCallText, importText, objectText, identifiersIn, renameWord, multiEditText,
  conditionEdit, addArgumentEdit, extendStringEdit, splitLineEdit, variantText, similarRewriteText,
} from './gen.js';
import { BASE, at, MIN } from './repo.js';
import { prettierWrap, blackWrap, joinWrapped, sortImports, expandObject } from './format.js';

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const isAI = (l) => l.label === 'agent' || l.label === 'modified';
const nonTrivial = (lines) => lines.map((l, i) => i).filter((i) => lines[i].label !== 'trivial');
const tag = (l, t) => (l.label === 'trivial' ? l : { ...l, tag: t });
const tagAll = (lines, t) => lines.map((l) => tag(l, t));
const fresh = (text, label, t) => ({ text, label, tag: t });
const insertAt = (arr, pos, items) => [...arr.slice(0, pos), ...items, ...arr.slice(pos)];
const trivialLine = (text = '}') => ({ text, label: 'trivial' });
const agentOf = (repo, rng, n, allowTrivial = true) => genBlock(rng, repo.used, n, 'agent', allowTrivial);
const humanOf = (repo, rng, n, allowTrivial = true) => genBlock(rng, repo.used, n, 'human', allowTrivial);
/** Truth for text produced by restructuring `line`: same author, trivial if only punctuation. */
const derived = (line, text, t) => (harnessTrivial(text) ? { text, label: 'trivial' } : { ...line, text, tag: t });

function humanFile(repo, rel, lines, ts, msg) {
  repo.human(rel, lines, ts);
  repo.commit(msg, ts);
}

/** A person's edit of an agent line: modified when one token changed, otherwise by the Dice rule. */
function personEdit(line, text, t, k = 1) {
  if (k === 1 || dice(text, line.text) >= 0.5) return { ...line, text, label: 'modified', tag: t };
  return { text, label: 'human', tag: `${t}-lowsim` };
}

function pickDisjoint(rng, lines, count, size, taken) {
  const out = [];
  for (let tries = 0; tries < 400 && out.length < count; tries++) {
    const s = randInt(rng, 3, lines.length - size - 3);
    const idx = Array.from({ length: size }, (_, j) => s + j);
    if (idx.some((i) => taken.has(i) || lines[i].label === 'trivial')) continue;
    // keep one untouched line between picks so each pick is its own small hunk
    if ([s - 1, s + size].some((i) => taken.has(i))) continue;
    idx.forEach((i) => taken.add(i));
    out.push(s);
  }
  return out;
}

export const HARD_SCENARIOS = [
  // ---- code moved between files -------------------------------------------------------
  {
    id: 'S11',
    group: 'Moved code',
    name: 'Block moved into an existing file',
    description: 'An agent writes a 60 to 100 line file. A person then moves a 6 to 14 line block of it into a different file that already exists (written by a person before the session) and commits. The moved lines stay `agent` (tag `moved-block`).',
    run(repo, rng) {
      const target = 'src/shared/common.js';
      const tbase = humanOf(repo, rng, randInt(rng, 30, 50));
      humanFile(repo, target, tbase, BASE, 'common helpers');
      const rel = 'src/orders/engine.js';
      const sid = repo.sessionId('s11');
      repo.prompt(sid, 'Write the order engine', at(0));
      const cur = agentOf(repo, rng, randInt(rng, 60, 100));
      repo.edit(sid, rel, cur, { ts: at(1) });
      repo.commit('agent: order engine', at(2));
      const L = randInt(rng, 6, 14);
      const s = randInt(rng, 10, cur.length - L - 10);
      const block = tagAll(cur.slice(s, s + L), 'moved-block');
      repo.human(target, insertAt(tbase, randInt(rng, 0, tbase.length), block), at(60));
      repo.human(rel, [...cur.slice(0, s), ...cur.slice(s + L)], at(60));
      repo.commit('move block into common.js', at(61));
    },
  },

  {
    id: 'S12',
    group: 'Moved code',
    name: 'Small move, 1 or 2 lines',
    description: 'An agent writes a 50 to 90 line file. A person moves three separate pieces of it, each 1 or 2 consecutive non-trivial lines, into an existing human file. Tags `moved-1`, `moved-2`. The lines stay `agent`.',
    run(repo, rng) {
      const target = 'src/shared/misc.js';
      const tbase = humanOf(repo, rng, 40);
      humanFile(repo, target, tbase, BASE, 'misc helpers');
      const rel = 'src/orders/calc.js';
      const sid = repo.sessionId('s12');
      repo.prompt(sid, 'Write the order calculations', at(0));
      const cur = agentOf(repo, rng, randInt(rng, 50, 90));
      repo.edit(sid, rel, cur, { ts: at(1) });
      repo.commit('agent: calculations', at(2));
      const taken = new Set();
      const pieces = [];
      for (const size of shuffle(rng, [1, 2, 1, 2]).slice(0, 3)) {
        const [s] = pickDisjoint(rng, cur, 1, size, taken);
        if (s != null) pieces.push({ s, size });
      }
      let moved = tbase;
      for (const { s, size } of pieces) moved = insertAt(moved, randInt(rng, 0, moved.length), tagAll(cur.slice(s, s + size), `moved-${size}`));
      repo.human(target, moved, at(60));
      repo.human(rel, cur.filter((_, i) => !pieces.some((p) => i >= p.s && i < p.s + p.size)), at(60));
      repo.commit('move small pieces to misc.js', at(61));
    },
  },

  {
    id: 'S13',
    group: 'Moved code',
    name: 'Move of exactly two non-trivial lines',
    description: 'An agent writes a file with three planted chunks, each with exactly two non-trivial lines and one or two trivial lines (`}` or `});`) around or between them. A person moves each chunk into an existing human file. The chunk is 3 or 4 physical lines but only 2 non-trivial ones. Tag `moved-2nt`. The lines stay `agent`.',
    run(repo, rng) {
      const target = 'src/shared/extras.js';
      const tbase = humanOf(repo, rng, 40);
      humanFile(repo, target, tbase, BASE, 'extras');
      const rel = 'src/orders/rules.js';
      const sid = repo.sessionId('s13');
      repo.prompt(sid, 'Write the order rules', at(0));
      let cur = agentOf(repo, rng, randInt(rng, 40, 70));
      const nt = () => fresh(newCodeText(rng, repo.used, false).text, 'agent');
      const chunks = [];
      for (let c = 0; c < 3; c++) {
        const chunk = c % 2 === 0
          ? [nt(), trivialLine('}'), nt()]
          : [trivialLine('});'), nt(), nt(), trivialLine('}')];
        chunks.push(chunk);
      }
      // plant from the end so earlier positions stay valid
      const spots = [randInt(rng, 5, 15), randInt(rng, 20, 30), randInt(rng, 35, 45)].map((p) => Math.min(p, cur.length - 1)).sort((a, b) => b - a);
      spots.forEach((p, i) => { cur = insertAt(cur, p, chunks[i]); });
      repo.edit(sid, rel, cur, { ts: at(1) });
      repo.commit('agent: order rules', at(2));
      const inChunk = new Set(chunks.flat());
      // after repo.edit the planted objects carry their session; look them up by identity
      let moved = tbase;
      for (const chunk of chunks) moved = insertAt(moved, randInt(rng, 0, moved.length), tagAll(chunk, 'moved-2nt'));
      repo.human(target, moved, at(60));
      repo.human(rel, cur.filter((l) => !inChunk.has(l)), at(60));
      repo.commit('move rule fragments to extras.js', at(61));
    },
  },

  {
    id: 'S14',
    group: 'Moved code',
    name: 'Moved, re-indented and one identifier renamed',
    description: 'An agent writes a 60 to 100 line file. A person moves an 8 to 14 line block into a new file, indents every line by two spaces and renames the identifier that occurs most often in the block. Lines containing it are `modified` (tag `moved-reindent-renamed`), the others stay `agent` (tag `moved-reindent`). Two human lines wrap the block.',
    run(repo, rng) {
      const rel = 'src/billing/charges.js';
      const sid = repo.sessionId('s14');
      repo.prompt(sid, 'Write the charge calculations', at(0));
      const cur = agentOf(repo, rng, randInt(rng, 60, 100));
      repo.edit(sid, rel, cur, { ts: at(1) });
      repo.commit('agent: charges', at(2));
      const L = randInt(rng, 8, 14);
      const s = randInt(rng, 10, cur.length - L - 10);
      const block = cur.slice(s, s + L);
      const counts = new Map();
      for (const l of block) for (const w of new Set(identifiersIn(l.text))) counts.set(w, (counts.get(w) || 0) + 1);
      const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
      const moved = block.map((l) => {
        if (l.label === 'trivial') return { ...l, text: l.text ? `  ${l.text}` : l.text };
        const reindented = `  ${l.text}`;
        if (best && identifiersIn(l.text).includes(best)) return { ...l, text: renameWord(reindented, best, `${best}V2`), label: 'modified', tag: 'moved-reindent-renamed' };
        return { ...l, text: reindented, tag: 'moved-reindent' };
      });
      const wrap = humanOf(repo, rng, 2, false);
      repo.human('src/billing/charge-helpers.js', [wrap[0], ...moved, wrap[1]], at(60));
      repo.human(rel, [...cur.slice(0, s), ...cur.slice(s + L)], at(60));
      repo.commit('extract charge helpers', at(61));
    },
  },

  {
    id: 'S15',
    group: 'Moved code',
    name: 'File renamed with git mv, then lightly edited',
    description: 'An agent writes a 40 to 100 line file and commits it. A person runs `git mv` to another directory, lightly edits 15% of the lines (`modified`, tag `renamed-edited`), fully rewrites 5% (`human`) and adds three lines of their own, in one commit. Untouched lines stay `agent` (tag `renamed-file`).',
    run(repo, rng) {
      const rel = 'src/legacy/formatters.js';
      const sid = repo.sessionId('s15');
      repo.prompt(sid, 'Write the formatters', at(0));
      const cur = agentOf(repo, rng, randInt(rng, 40, 100));
      repo.edit(sid, rel, cur, { ts: at(1) });
      repo.commit('agent: formatters', at(2));
      const idx = shuffle(rng, nonTrivial(cur));
      const light = new Set(idx.slice(0, Math.round(0.15 * idx.length)));
      const rewritten = new Set(idx.slice(Math.round(0.15 * idx.length), Math.round(0.2 * idx.length)));
      let next = cur.map((l, i) => {
        if (light.has(i)) return { ...l, text: lightEditText(rng, repo.used, l.text), label: 'modified', tag: 'renamed-edited' };
        if (rewritten.has(i)) return { text: rewriteText(rng, repo.used, l.text), label: 'human', tag: 'renamed-rewritten' };
        return tag(l, 'renamed-file');
      });
      for (let k = 0; k < 3; k++) next = insertAt(next, randInt(rng, 0, next.length), humanOf(repo, rng, 1, false).map((l) => tag(l, 'renamed-added')));
      const to = 'src/core/formatters.js';
      repo.rename(rel, to);
      repo.human(to, next, at(60));
      repo.commit('move formatters to core and tweak', at(61));
    },
  },

  {
    id: 'S16',
    group: 'Moved code',
    name: 'Agent splits human code into a new file',
    description: 'A person wrote a 50 to 80 line file before the session. The agent creates a new file that contains an 8 to 14 line block taken from it (plus a few lines of its own) and edits the old file to drop the block. One commit. The moved lines are still `human` (tag `agent-moved-human`); the agent\'s own new lines are `agent`. Debatable only in that the agent typed the lines again; the rule is that moving a person\'s text does not make it the agent\'s.',
    run(repo, rng) {
      const rel = 'src/reports/summary.js';
      const base = humanOf(repo, rng, randInt(rng, 50, 80));
      humanFile(repo, rel, base, BASE, 'summary report');
      const sid = repo.sessionId('s16');
      repo.prompt(sid, 'Split the summary helpers into their own module', at(0));
      const L = randInt(rng, 8, 14);
      const s = randInt(rng, 8, base.length - L - 8);
      const moved = tagAll(base.slice(s, s + L), 'agent-moved-human');
      const header = agentOf(repo, rng, 2, false);
      const footer = agentOf(repo, rng, randInt(rng, 2, 4), false);
      repo.edit(sid, 'src/reports/summary-helpers.js', [...header, ...moved, ...footer], { ts: at(1) });
      const imports = agentOf(repo, rng, 2, false);
      repo.edit(sid, rel, [...imports, ...base.slice(0, s), ...base.slice(s + L)], { ts: at(2), tool: 'Edit' });
      repo.commit('agent: split summary helpers', at(3));
    },
  },

  // ---- formatters that change line structure ------------------------------------------
  {
    id: 'S17',
    group: 'Formatters',
    name: 'Formatter wraps long lines',
    description: 'A file holds person-written lines from before the session with an agent block inserted into the middle. Both contain long call statements (over 80 characters, or over 88 in the Python variant). A formatter pass written for the benchmark (prettier-like at 80, black-like at 88, chosen per seed) wraps them. Wrapped agent lines stay `agent` (tag `wrapped`), wrapped person lines stay `human` (tag `wrapped-human`). Wrapped lines that are only punctuation are trivial.',
    run(repo, rng) {
      const py = rng() < 0.5;
      const lang = py ? 'py' : 'js';
      const rel = `src/format/calls.${py ? 'py' : 'js'}`;
      const longs = (label, n) => Array.from({ length: n }, () => ({ text: longCallText(rng, repo.used, lang), label }));
      let base = humanOf(repo, rng, 20);
      for (const l of longs('human', 6)) base = insertAt(base, randInt(rng, 0, base.length), [l]);
      humanFile(repo, rel, base, BASE, 'call helpers');
      const sid = repo.sessionId('s17');
      repo.prompt(sid, 'Add the remaining call helpers', at(0));
      let block = agentOf(repo, rng, 12);
      for (const l of longs('agent', 6)) block = insertAt(block, randInt(rng, 0, block.length), [l]);
      const p = randInt(rng, 4, base.length - 4);
      const withAgent = insertAt(base, p, block);
      repo.edit(sid, rel, withAgent, { ts: at(1), tool: 'Edit' });
      repo.commit('agent: call helpers', at(2));
      const out = withAgent.flatMap((l) => {
        const wrap = py ? blackWrap(l.text, 88) : prettierWrap(l.text, 80);
        if (wrap.length === 1) return [l];
        return wrap.map((t) => derived(l, t, l.label === 'human' ? 'wrapped-human' : 'wrapped'));
      });
      humanFile(repo, rel, out, at(40), 'chore: format');
    },
  },

  {
    id: 'S18',
    group: 'Formatters',
    name: 'Formatter joins lines',
    description: 'A file holds person-written lines from before the session with an agent block inserted. Both contain call statements that were wrapped over three to six lines (written to a 40 column limit). A formatter pass with a wider limit (80 for JavaScript, 88 for Python, chosen per seed) joins each statement into one line. The joined line keeps the author of the statement: `agent` (tag `joined`) or `human` (tag `joined-human`).',
    run(repo, rng) {
      const py = rng() < 0.5;
      const lang = py ? 'py' : 'js';
      const rel = `src/format/joined.${py ? 'py' : 'js'}`;
      let grp = 0;
      const stmts = (label, n) => Array.from({ length: n }, () => {
        const logical = mediumCallText(rng, repo.used, lang);
        const g = ++grp;
        const wrapped = py ? blackWrap(logical, 40) : prettierWrap(logical, 40);
        return wrapped.map((t) => ({ text: t, label: harnessTrivial(t) ? 'trivial' : label, grp: g }));
      });
      // insert only between statements, never inside a wrapped one
      const boundaries = (lines) => Array.from({ length: lines.length + 1 }, (_, i) => i)
        .filter((i) => i === 0 || i === lines.length || !lines[i].grp || lines[i].grp !== lines[i - 1].grp);
      const spliceStmts = (lines, label, n) => {
        let out = lines;
        for (const s of stmts(label, n)) out = insertAt(out, pick(rng, boundaries(out)), s);
        return out;
      };
      const base = spliceStmts(humanOf(repo, rng, 20), 'human', 6);
      humanFile(repo, rel, base, BASE, 'call helpers');
      const sid = repo.sessionId('s18');
      repo.prompt(sid, 'Add the remaining call helpers', at(0));
      const block = spliceStmts(agentOf(repo, rng, 12), 'agent', 6);
      const withAgent = insertAt(base, pick(rng, boundaries(base).filter((i) => i > 3 && i < base.length - 3)), block);
      repo.edit(sid, rel, withAgent, { ts: at(1), tool: 'Edit' });
      repo.commit('agent: call helpers', at(2));
      const out = [];
      for (let i = 0; i < withAgent.length; i++) {
        const l = withAgent[i];
        if (!l.grp) { out.push(l); continue; }
        let j = i;
        while (j + 1 < withAgent.length && withAgent[j + 1].grp === l.grp) j++;
        const group = withAgent.slice(i, j + 1);
        const text = joinWrapped(group.map((g) => g.text));
        out.push({ ...group[0], text, tag: group[0].label === 'human' ? 'joined-human' : 'joined', grp: undefined });
        i = j;
      }
      humanFile(repo, rel, out, at(40), 'chore: format');
    },
  },

  {
    id: 'S19',
    group: 'Formatters',
    name: 'Imports sorted',
    description: 'A file starts with 6 to 8 person-written import lines. The agent adds 6 to 10 more imports at the end of the block and some body lines. A person runs an import sorter (by module path) over the block. No text changes; only the order. Authors are unchanged: tags `sorted` (agent) and `sorted-human`.',
    run(repo, rng) {
      const rel = 'src/app/entry.js';
      const imports = (label, n) => Array.from({ length: n }, () => ({ text: importText(rng, repo.used), label }));
      const hImports = imports('human', randInt(rng, 6, 8));
      const base = [...hImports, trivialLine(''), ...humanOf(repo, rng, 20)];
      humanFile(repo, rel, base, BASE, 'entry point');
      const sid = repo.sessionId('s19');
      repo.prompt(sid, 'Wire up the new modules in the entry point', at(0));
      const aImports = imports('agent', randInt(rng, 6, 10));
      const body = agentOf(repo, rng, 8);
      const next = [...hImports, ...aImports, ...base.slice(hImports.length)];
      const withBody = insertAt(next, next.length - 5, body);
      repo.edit(sid, rel, withBody, { ts: at(1), tool: 'Edit' });
      repo.commit('agent: wire modules', at(2));
      const block = withBody.slice(0, hImports.length + aImports.length);
      const sortedTexts = sortImports(block.map((l) => l.text));
      const byText = new Map(block.map((l) => [l.text, l]));
      const sorted = sortedTexts.map((t) => tag(byText.get(t), byText.get(t).label === 'human' ? 'sorted-human' : 'sorted'));
      humanFile(repo, rel, [...sorted, ...withBody.slice(block.length)], at(40), 'chore: sort imports');
    },
  },

  {
    id: 'S20',
    group: 'Formatters',
    name: 'One-line objects expanded',
    description: 'A file holds person-written lines from before the session, with an agent block inserted. Both contain one-line object literals with three properties. A formatter rule expands every one into one property per line. Authors are unchanged: tags `expanded` (agent) and `expanded-human`. The closing `};` is trivial.',
    run(repo, rng) {
      const rel = 'src/config/defaults.js';
      const objs = (label, n) => Array.from({ length: n }, () => ({ text: objectText(rng, repo.used), label }));
      let base = humanOf(repo, rng, 20);
      for (const l of objs('human', 6)) base = insertAt(base, randInt(rng, 0, base.length), [l]);
      humanFile(repo, rel, base, BASE, 'defaults');
      const sid = repo.sessionId('s20');
      repo.prompt(sid, 'Add the remaining defaults', at(0));
      let block = agentOf(repo, rng, 12);
      for (const l of objs('agent', 6)) block = insertAt(block, randInt(rng, 0, block.length), [l]);
      const withAgent = insertAt(base, randInt(rng, 4, base.length - 4), block);
      repo.edit(sid, rel, withAgent, { ts: at(1), tool: 'Edit' });
      repo.commit('agent: defaults', at(2));
      const out = withAgent.flatMap((l) => {
        const parts = expandObject(l.text);
        return parts ? parts.map((t) => derived(l, t, l.label === 'human' ? 'expanded-human' : 'expanded')) : [l];
      });
      humanFile(repo, rel, out, at(40), 'chore: expand objects');
    },
  },

  // ---- rebases ------------------------------------------------------------------------
  {
    id: 'S21',
    group: 'Rebases',
    name: 'Rebase with much later committer dates',
    description: 'On a feature branch two agent sessions and a person make three commits (agent creates A; a second session edits A and creates B; the person lightly edits 20% of B and adds three lines). Meanwhile a person commits an unrelated file to main. A real `git rebase main` replays the branch with committer dates three days later than the author dates; then main fast-forwards. Truth does not change: tags `rebased-agent`, `rebased-edited` (modified), `rebased-human`, `rebased-main-human`.',
    run(repo, rng) {
      repo.checkout('feature', { create: true });
      const s1 = repo.sessionId('s21');
      repo.prompt(s1, 'Create the notification service', at(0));
      let a = agentOf(repo, rng, randInt(rng, 30, 50));
      repo.edit(s1, 'src/notify/service.js', a, { ts: at(1) });
      repo.commit('agent: notification service', at(2));
      const s2 = repo.sessionId('s21');
      repo.prompt(s2, 'Add retries and a queue', at(10));
      a = insertAt(a, randInt(rng, 3, a.length - 3), agentOf(repo, rng, randInt(rng, 5, 10)));
      repo.edit(s2, 'src/notify/service.js', a, { ts: at(11), tool: 'Edit' });
      const b = agentOf(repo, rng, randInt(rng, 20, 30));
      repo.edit(s2, 'src/notify/queue.js', b, { ts: at(12) });
      repo.commit('agent: retries and queue', at(13));
      const idx = shuffle(rng, nonTrivial(b));
      const light = new Set(idx.slice(0, Math.round(0.2 * idx.length)));
      let bNext = b.map((l, i) => (light.has(i) ? { ...l, text: lightEditText(rng, repo.used, l.text), label: 'modified', tag: 'rebased-edited' } : tag(l, 'rebased-agent')));
      for (let k = 0; k < 3; k++) bNext = insertAt(bNext, randInt(rng, 0, bNext.length), humanOf(repo, rng, 1, false).map((l) => tag(l, 'rebased-human')));
      repo.human('src/notify/queue.js', bNext, at(20));
      repo.commit('tweak the queue', at(21));
      repo.setTruth('src/notify/service.js', tagAll(a, 'rebased-agent'));

      repo.checkout('main');
      repo.human('src/notify/config.js', tagAll(humanOf(repo, rng, 15), 'rebased-main-human'), at(5));
      repo.commit('notify config', at(5));
      repo.checkout('feature');
      repo.rebase('main', at(0) + 3 * DAY);
      repo.checkout('main');
      repo.git(['merge', '--ff-only', '-q', 'feature']);
    },
  },

  {
    id: 'S22',
    group: 'Rebases',
    name: 'Rebase puts a pre-session human commit on top',
    description: 'A person commits work on a side branch before the session: ten lines inserted near the top of a shared file, and a new file with a 5-line block. The agent session then runs on main: it inserts lines near the bottom of the shared file that are one-token variants of five of the person\'s lines, and creates a file containing the same 5-line block. A real `git rebase main` then replays the person\'s commit with a committer date two days later than the session. Attribution uses max(author, committer), so the person\'s lines now look newer than the agent\'s. Truth: the person\'s lines stay `human` (tags `lookalike-fuzzy`, `lookalike-block`, `rebased-human`), the agent\'s are `agent`.',
    run(repo, rng) {
      const F = 'src/billing/rules.js', G = 'src/billing/defaults.js', H = 'src/billing/seed.js';
      const base = humanOf(repo, rng, randInt(rng, 45, 60));
      humanFile(repo, F, base, BASE, 'billing rules');
      repo.checkout('human-work', { create: true });
      const p1 = randInt(rng, 2, 10);
      const hIns = humanOf(repo, rng, randInt(rng, 8, 10), false).map((l, i) => tag(l, i < 5 ? 'lookalike-fuzzy' : 'rebased-human'));
      const block = humanOf(repo, rng, 5, false).map((l) => tag(l, 'lookalike-block'));
      const gLines = [...tagAll(humanOf(repo, rng, 8), 'rebased-human'), ...block, ...tagAll(humanOf(repo, rng, 6), 'rebased-human')];
      repo.human(F, insertAt(base, p1, hIns), BASE + 2 * HOUR);
      repo.human(G, gLines, BASE + 2 * HOUR);
      repo.commit('human: billing rules and defaults', BASE + 2 * HOUR);

      repo.checkout('main');
      repo.setTruth(F, base);
      repo.dropTruth(G);
      const sid = repo.sessionId('s22');
      repo.prompt(sid, 'Add the new billing seed data and rules', at(0));
      const p2 = base.length - randInt(rng, 2, 10);
      const aIns = [
        ...hIns.slice(0, 5).map((l) => ({ text: variantText(rng, repo.used, l.text), label: 'agent', tag: 'agent-variant' })),
        ...agentOf(repo, rng, 4, false),
      ];
      repo.edit(sid, F, insertAt(base, p2, aIns), { ts: at(1), tool: 'Edit' });
      const hLines = [...agentOf(repo, rng, 15), ...block.map((l) => ({ text: l.text, label: 'agent', tag: 'agent-copy' })), ...agentOf(repo, rng, 8)];
      repo.edit(sid, H, hLines, { ts: at(2) });
      repo.commit('agent: billing seed', at(3));

      repo.checkout('human-work');
      repo.rebase('main', at(0) + 2 * DAY);
      repo.checkout('main');
      repo.git(['merge', '--ff-only', '-q', 'human-work']);
      repo.setTruth(F, [...base.slice(0, p1), ...hIns, ...base.slice(p1, p2), ...aIns, ...base.slice(p2)]);
      repo.setTruth(G, gLines);
    },
  },

  {
    id: 'S23',
    group: 'Rebases',
    name: 'Interactive rebase reorders commits',
    description: 'History is three commits: an agent creates a file; a person inserts eight lines near the top of a shared file; a later agent session inserts lines near the bottom of that file (five of them one-token variants of the person\'s lines) and creates another file. A real `git rebase -i` reverses the three commits, which gives every commit a new committer date two days later. The final files are the same, and the person\'s lines were authored before the agent\'s. Truth is unchanged: person lines `human` (tags `reorder-lookalike`, `reorder-human`), agent lines `agent`.',
    run(repo, rng) {
      const F = 'src/jobs/scheduler.js';
      const base = humanOf(repo, rng, randInt(rng, 45, 60));
      humanFile(repo, F, base, BASE, 'scheduler');
      const baseSha = repo.head();
      const s1 = repo.sessionId('s23');
      repo.prompt(s1, 'Write the job runner', at(0));
      repo.edit(s1, 'src/jobs/runner.js', agentOf(repo, rng, randInt(rng, 30, 50)), { ts: at(1) });
      repo.commit('agent: job runner', at(2));
      const p1 = randInt(rng, 2, 10);
      const hIns = humanOf(repo, rng, 8, false).map((l, i) => tag(l, i < 5 ? 'reorder-lookalike' : 'reorder-human'));
      const afterHuman = insertAt(base, p1, hIns);
      repo.human(F, afterHuman, at(5));
      repo.commit('human: scheduler hooks', at(5));
      const s2 = repo.sessionId('s23');
      repo.prompt(s2, 'Extend the scheduler and add the retry policy', at(20));
      const p2 = afterHuman.length - randInt(rng, 2, 10);
      const aIns = [
        ...hIns.slice(0, 5).map((l) => ({ text: variantText(rng, repo.used, l.text), label: 'agent', tag: 'agent-variant' })),
        ...agentOf(repo, rng, 4, false),
      ];
      const final = insertAt(afterHuman, p2, aIns);
      repo.edit(s2, F, final, { ts: at(21), tool: 'Edit' });
      repo.edit(s2, 'src/jobs/retry.js', agentOf(repo, rng, randInt(rng, 20, 30)), { ts: at(22) });
      repo.commit('agent: scheduler and retry', at(23));
      repo.rebaseReorder(baseSha, [2, 1, 0], at(0) + 2 * DAY);
    },
  },

  {
    id: 'S24',
    group: 'Rebases',
    name: 'Commit amended by a person',
    description: 'An agent writes a 40 to 80 line file and commits it. A person lightly edits 25% of the lines (`modified`, tag `amend-edited`), fully rewrites 10% (`human`), adds four lines, and runs `git commit --amend`. The author date stays at the agent\'s time and the committer date is two days later. Untouched lines are `agent` (tag `amend-agent`).',
    run(repo, rng) {
      const rel = 'src/mail/templates.js';
      const sid = repo.sessionId('s24');
      repo.prompt(sid, 'Write the mail templates', at(0));
      const cur = agentOf(repo, rng, randInt(rng, 40, 80));
      repo.edit(sid, rel, cur, { ts: at(1) });
      repo.commit('agent: mail templates', at(2));
      const idx = shuffle(rng, nonTrivial(cur));
      const light = new Set(idx.slice(0, Math.round(0.25 * idx.length)));
      const rewritten = new Set(idx.slice(Math.round(0.25 * idx.length), Math.round(0.35 * idx.length)));
      let next = cur.map((l, i) => {
        if (light.has(i)) return { ...l, text: lightEditText(rng, repo.used, l.text), label: 'modified', tag: 'amend-edited' };
        if (rewritten.has(i)) return { text: rewriteText(rng, repo.used, l.text), label: 'human', tag: 'amend-rewritten' };
        return tag(l, 'amend-agent');
      });
      for (let k = 0; k < 4; k++) next = insertAt(next, randInt(rng, 0, next.length), humanOf(repo, rng, 1, false).map((l) => tag(l, 'amend-added')));
      repo.human(rel, next, at(30));
      repo.amend(at(0) + 2 * DAY);
    },
  },

  // ---- squash merges ------------------------------------------------------------------
  {
    id: 'S25',
    group: 'Squash merges',
    name: 'Squash merge of a mixed branch',
    description: 'A feature branch has four commits: the agent creates file A; a person creates file B and lightly edits 20% of A and rewrites 8%; a second agent session inserts lines into B and lightly changes three of the person\'s lines; a person appends four lines to A. A real `git merge --squash` puts all of it into one commit on main dated 90 minutes later. Tags `squash-agent`, `squash-edited` (modified), `squash-rewritten`, `squash-human`, `squash-agent-in-human` (agent lines in B).',
    run(repo, rng) {
      repo.checkout('feature', { create: true });
      const A = 'src/search/index.js', B = 'src/search/query.js';
      const s1 = repo.sessionId('s25');
      repo.prompt(s1, 'Build the search index', at(0));
      const a = agentOf(repo, rng, randInt(rng, 30, 50));
      repo.edit(s1, A, a, { ts: at(1) });
      repo.commit('agent: search index', at(2));
      const idx = shuffle(rng, nonTrivial(a));
      const light = new Set(idx.slice(0, Math.round(0.2 * idx.length)));
      const rewritten = new Set(idx.slice(Math.round(0.2 * idx.length), Math.round(0.28 * idx.length)));
      const aEdited = a.map((l, i) => {
        if (light.has(i)) return { ...l, text: lightEditText(rng, repo.used, l.text), label: 'modified', tag: 'squash-edited' };
        if (rewritten.has(i)) return { text: rewriteText(rng, repo.used, l.text), label: 'human', tag: 'squash-rewritten' };
        return tag(l, 'squash-agent');
      });
      const b = tagAll(humanOf(repo, rng, randInt(rng, 20, 30)), 'squash-human');
      repo.human(A, aEdited, at(15));
      repo.human(B, b, at(15));
      repo.commit('human: query module and tweaks', at(16));
      const s2 = repo.sessionId('s25');
      repo.prompt(s2, 'Extend the query module', at(25));
      const bNext = [...b];
      const changed = shuffle(rng, nonTrivial(bNext)).slice(0, 3);
      for (const i of changed) bNext[i] = fresh(lightEditText(rng, repo.used, bNext[i].text), 'agent', 'squash-agent-edit-of-human');
      let bFinal = bNext;
      for (let k = 0; k < 2; k++) bFinal = insertAt(bFinal, randInt(rng, 0, bFinal.length), agentOf(repo, rng, randInt(rng, 2, 4)).map((l) => tag(l, 'squash-agent-in-human')));
      repo.edit(s2, B, bFinal, { ts: at(26), tool: 'Edit' });
      repo.commit('agent: query extensions', at(27));
      const aFinal = [...aEdited, ...tagAll(humanOf(repo, rng, 4, false), 'squash-human')];
      repo.human(A, aFinal, at(40));
      repo.commit('human: append to index', at(41));
      repo.checkout('main');
      repo.squashMerge('feature', 'feat: search (squashed)', at(90));
    },
  },

  {
    id: 'S26',
    group: 'Squash merges',
    name: 'Squash merge that includes pre-session human work',
    description: 'A feature branch starts with two person commits before the session: a 40 to 60 line file H and a file G with a 5-line block. The agent session then inserts into H six one-token variants of the person\'s lines and creates a file that contains the same 5-line block. The branch is squashed into main with a commit dated 90 minutes after the session started, so the person\'s lines now carry a date later than the agent\'s edits. Truth: the person\'s lines are `human` (tags `squash-presession-human`, `squash-lookalike-fuzzy`, `squash-lookalike-block`).',
    run(repo, rng) {
      repo.checkout('feature', { create: true });
      const H = 'src/export/pipeline.js', G = 'src/export/defaults.js', N = 'src/export/seed.js';
      const hBase = humanOf(repo, rng, randInt(rng, 40, 60)).map((l) => tag(l, 'squash-presession-human'));
      repo.human(H, hBase, BASE + HOUR);
      repo.commit('human: export pipeline', BASE + HOUR);
      const block = humanOf(repo, rng, 5, false).map((l) => tag(l, 'squash-lookalike-block'));
      const gLines = [...tagAll(humanOf(repo, rng, 8), 'squash-presession-human'), ...block, ...tagAll(humanOf(repo, rng, 6), 'squash-presession-human')];
      repo.human(G, gLines, BASE + 2 * HOUR);
      repo.commit('human: export defaults', BASE + 2 * HOUR);

      const sid = repo.sessionId('s26');
      repo.prompt(sid, 'Add the export seed data and extend the pipeline', at(0));
      const srcIdx = shuffle(rng, nonTrivial(hBase)).slice(0, 6);
      const marked = hBase.map((l, i) => (srcIdx.includes(i) ? { ...l, tag: 'squash-lookalike-fuzzy' } : l));
      let next = marked;
      for (const i of srcIdx) next = insertAt(next, randInt(rng, 0, next.length), [{ text: variantText(rng, repo.used, hBase[i].text), label: 'agent', tag: 'agent-variant' }]);
      repo.edit(sid, H, next, { ts: at(1), tool: 'Edit' });
      repo.edit(sid, N, [...agentOf(repo, rng, 15), ...block.map((l) => ({ text: l.text, label: 'agent', tag: 'agent-copy' })), ...agentOf(repo, rng, 8)], { ts: at(2) });
      repo.commit('agent: export seed', at(3));
      repo.checkout('main');
      repo.squashMerge('feature', 'feat: export (squashed)', at(90));
    },
  },

  {
    id: 'S27',
    group: 'Squash merges',
    name: 'Squash dated before some agent edits',
    description: 'Three agent sessions work on a feature branch (a new file, an edit plus a second file, an edit plus a third file; the last at minute 50). A real `git merge --squash` puts the branch into one commit on main whose author and committer dates are minute 10 (a back-dated squash, as with `--date` of the first branch commit, or a skewed clock). Truth: every line is `agent` and credited to the session that wrote it (tag `squash-early-date`). Debatable how common such dates are; the rule applies because the lines were written by the agent whatever the commit says.',
    run(repo, rng) {
      repo.checkout('feature', { create: true });
      const A = 'src/ledger/entries.js', B = 'src/ledger/totals.js', C = 'src/ledger/export.js';
      const s1 = repo.sessionId('s27');
      repo.prompt(s1, 'Write the ledger entries', at(0));
      const a = agentOf(repo, rng, randInt(rng, 30, 50));
      repo.edit(s1, A, a, { ts: at(1) });
      repo.commit('agent: entries', at(2));
      const s2 = repo.sessionId('s27');
      repo.prompt(s2, 'Add totals', at(20));
      const a2 = insertAt(a, randInt(rng, 3, a.length - 3), agentOf(repo, rng, randInt(rng, 4, 8)));
      repo.edit(s2, A, a2, { ts: at(21), tool: 'Edit' });
      const b = agentOf(repo, rng, randInt(rng, 25, 40));
      repo.edit(s2, B, b, { ts: at(22) });
      repo.commit('agent: totals', at(23));
      const s3 = repo.sessionId('s27');
      repo.prompt(s3, 'Add the export', at(48));
      const b2 = insertAt(b, randInt(rng, 3, b.length - 3), agentOf(repo, rng, randInt(rng, 4, 8)));
      repo.edit(s3, B, b2, { ts: at(49), tool: 'Edit' });
      repo.edit(s3, C, agentOf(repo, rng, randInt(rng, 20, 30)), { ts: at(50) });
      repo.commit('agent: export', at(51));
      repo.checkout('main');
      repo.squashMerge('feature', 'feat: ledger (squashed)', at(10));
      for (const rel of [A, B, C]) {
        const f = repo.files.get(rel);
        repo.setTruth(rel, f.lines.map((l) => tag(l, 'squash-early-date')));
      }
    },
  },

  // ---- AI code the person then edited -------------------------------------------------
  {
    id: 'S28',
    group: 'Human edits of agent code',
    name: 'Realistic human edits of agent lines',
    description: 'The agent writes a 50 to 80 line file with planted lines of the shapes people edit. A person then: renames the most common identifier everywhere it occurs, changes four conditions, adds an argument to four calls, extends four strings or comments, splits four statements over two lines, joins four pairs of lines into one, and deletes four lines while typing four similar ones elsewhere. Labels: renames, conditions, arguments and strings are light edits (`modified`, tags `renamed-ident`, `changed-condition`, `added-argument`, `extended-string`). A split or join is reformatting and stays `agent` (tags `split-line`, `joined-lines`). Debatable: the four typed-in similar lines (tag `deleted-then-similar`) are labelled `human` when their Dice similarity to the deleted line is in [0.5, 0.72), because the person typed a new line.',
    run(repo, rng) {
      const rel = 'src/orders/pipeline.js';
      const sid = repo.sessionId('s28');
      repo.prompt(sid, 'Write the order pipeline', at(0));
      let cur = agentOf(repo, rng, randInt(rng, 50, 80));
      const plant = (make, n, mark) => {
        for (let i = 0; i < n; i++) {
          let texts;
          do texts = make(); while (texts.some((t) => repo.used.has(t.trim())));
          texts.forEach((t) => repo.used.add(t.trim()));
          cur = insertAt(cur, randInt(rng, 1, cur.length - 1), texts.map((t) => ({ text: t, label: 'agent', mark })));
        }
      };
      const word = () => pick(rng, ['order', 'cart', 'invoice', 'ledger']) + pick(rng, ['Ids', 'List', 'Map']);
      plant(() => [`  if (${word()}.total > ${randInt(rng, 10, 900)}) {`], 4, 'cond');
      plant(() => [`  const ${word()} = ${pick(rng, ['load', 'parse', 'merge'])}Entry(${word()}.status);`], 4, 'arg');
      plant(() => [`  const ${word()} = '${pick(rng, ['stale', 'retry', 'cached'])}-${pick(rng, ['rows', 'values'])}';`], 4, 'str');
      plant(() => [`  const ${word()} = ${pick(rng, ['load', 'parse', 'merge'])}Batch(${word()}, ${word()});`], 4, 'split');
      plant(() => [`  const ${word()} = ${randInt(rng, 2, 99)};`, `  const ${word()} = ${randInt(rng, 2, 99)};`], 4, 'join');
      repo.edit(sid, rel, cur, { ts: at(1) });
      repo.commit('agent: order pipeline', at(2));

      const marks = (m) => cur.map((l, i) => i).filter((i) => cur[i].mark === m);
      const edited = new Map(); // index -> replacement lines
      // rename the most frequent identifier across plain lines
      const counts = new Map();
      cur.forEach((l) => { if (!l.mark && l.label !== 'trivial') for (const w of new Set(identifiersIn(l.text))) counts.set(w, (counts.get(w) || 0) + 1); });
      const [renamed] = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] || [];
      cur.forEach((l, i) => {
        if (renamed && !l.mark && l.label !== 'trivial' && identifiersIn(l.text).includes(renamed)) {
          edited.set(i, [{ ...l, text: renameWord(l.text, renamed, `${renamed}Next`), label: 'modified', tag: 'renamed-ident' }]);
        }
      });
      const apply = (m, fn, t) => marks(m).forEach((i) => {
        const text = fn(cur[i].text);
        if (text) edited.set(i, [{ ...cur[i], text, label: 'modified', tag: t }]);
      });
      apply('cond', conditionEdit, 'changed-condition');
      apply('arg', addArgumentEdit, 'added-argument');
      apply('str', extendStringEdit, 'extended-string');
      marks('split').forEach((i) => {
        const parts = splitLineEdit(cur[i].text);
        if (parts) edited.set(i, parts.map((t) => ({ ...cur[i], text: t, tag: 'split-line' })));
      });
      for (const i of marks('join')) {
        if (edited.has(i) || cur[i + 1]?.mark !== 'join') continue;
        edited.set(i, [{ ...cur[i], text: `${cur[i].text} ${cur[i + 1].text.trim()}`, tag: 'joined-lines' }]);
        edited.set(i + 1, []);
      }
      // delete four plain lines, type four similar ones somewhere else
      const plain = shuffle(rng, cur.map((l, i) => i).filter((i) => !cur[i].mark && !edited.has(i) && cur[i].label !== 'trivial'));
      const typed = [];
      for (const i of plain.slice(0, 4)) {
        const similar = similarRewriteText(rng, repo.used, cur[i].text);
        if (!similar) continue;
        edited.set(i, []);
        typed.push({ text: similar, label: 'human', tag: 'deleted-then-similar' });
      }
      let next = cur.flatMap((l, i) => (edited.has(i) ? edited.get(i) : [l])).map((l) => { const { mark, ...rest } = l; return rest; });
      for (const t of typed) next = insertAt(next, randInt(rng, 0, next.length), [t]);
      repo.human(rel, next, at(60));
      repo.commit('human: refactor the pipeline', at(61));
    },
  },

  {
    id: 'S29',
    group: 'Human edits of agent code',
    name: 'Human edits of rising intensity',
    description: 'The agent writes a 60 to 100 line file. A person changes 15% of the lines in one token, 15% in two, 10% in three, 5% in four, and fully rewrites 15%. Truth: one token is always `modified`; with more tokens the line is `modified` when the harness trigram Dice with the old line is at least 0.5 and `human` below that (tags `edit-k1` to `edit-k4`, `edit-k2-lowsim` and so on, `rewritten`). Debatable: a line changed in three tokens is still partly the agent\'s; 0.5 is the rule the benchmark already uses to call a rewrite human.',
    run(repo, rng) {
      const rel = 'src/pricing/engine.js';
      const sid = repo.sessionId('s29');
      repo.prompt(sid, 'Write the pricing engine', at(0));
      const cur = agentOf(repo, rng, randInt(rng, 60, 100));
      repo.edit(sid, rel, cur, { ts: at(1) });
      repo.commit('agent: pricing engine', at(2));
      const idx = shuffle(rng, nonTrivial(cur));
      const share = (f) => Math.round(f * idx.length);
      const plan = new Map();
      let at0 = 0;
      for (const [k, f] of [[1, 0.15], [2, 0.15], [3, 0.1], [4, 0.05], ['rewrite', 0.15]]) {
        for (const i of idx.slice(at0, at0 + share(f))) plan.set(i, k);
        at0 += share(f);
      }
      const next = cur.map((l, i) => {
        const k = plan.get(i);
        if (k == null) return tag(l, 'untouched');
        try {
          if (k === 'rewrite') return { text: rewriteText(rng, repo.used, l.text), label: 'human', tag: 'rewritten' };
          return personEdit(l, multiEditText(rng, repo.used, l.text, k), `edit-k${k}`, k);
        } catch { return tag(l, 'untouched'); }
      });
      repo.human(rel, next, at(60));
      repo.commit('human: tweak the pricing engine', at(61));
    },
  },

  {
    id: 'S30',
    group: 'Human edits of agent code',
    name: 'Person rewrites most of an agent file',
    description: 'The agent writes a 50 to 90 line file. A person rewrites 60% of its non-trivial lines wholly (new line, Dice below 0.5 to the old one, tag `rewritten`; `human`), deletes 10%, and leaves the rest alone (`agent`, tag `kept`). New lines come from the same generator as the agent\'s, so they resemble the neighbours.',
    run(repo, rng) {
      const rel = 'src/inventory/sync.js';
      const sid = repo.sessionId('s30');
      repo.prompt(sid, 'Write the inventory sync', at(0));
      const cur = agentOf(repo, rng, randInt(rng, 50, 90));
      repo.edit(sid, rel, cur, { ts: at(1) });
      repo.commit('agent: inventory sync', at(2));
      const idx = shuffle(rng, nonTrivial(cur));
      const rewrite = new Set(idx.slice(0, Math.round(0.6 * idx.length)));
      const del = new Set(idx.slice(Math.round(0.6 * idx.length), Math.round(0.7 * idx.length)));
      const next = cur.flatMap((l, i) => {
        if (rewrite.has(i)) return [{ text: rewriteText(rng, repo.used, l.text), label: 'human', tag: 'rewritten' }];
        if (del.has(i)) return [];
        return [tag(l, 'kept')];
      });
      repo.human(rel, next, at(60));
      repo.commit('human: rework inventory sync', at(61));
    },
  },

  // ---- agent edits human code ---------------------------------------------------------
  {
    id: 'S31',
    group: 'Agent edits of human code',
    name: 'Agent lightly changes a person\'s lines',
    description: 'A person wrote a 60 to 100 line file before the session. The agent changes 8 to 15 of its lines in three edits, one token each, plus three lines in two tokens. Truth: the new line was written by the agent (`agent`, tags `agent-light-edit-of-human`, `agent-two-token-edit-of-human`), the other lines stay `human`.',
    run(repo, rng) {
      const rel = 'src/accounts/profile.js';
      const base = humanOf(repo, rng, randInt(rng, 60, 100));
      humanFile(repo, rel, base, BASE, 'profile module');
      const sid = repo.sessionId('s31');
      repo.prompt(sid, 'Tidy the profile module', at(0));
      let cur = base;
      const idx = shuffle(rng, nonTrivial(base));
      const total = randInt(rng, 8, 15);
      const picks = idx.slice(0, total + 3);
      for (let round = 0; round < 3; round++) {
        const mine = picks.filter((_, j) => j % 3 === round);
        cur = cur.map((l, i) => {
          if (!mine.includes(i)) return l;
          const two = picks.indexOf(i) >= total;
          return fresh(multiEditText(rng, repo.used, base[i].text, two ? 2 : 1), 'agent', two ? 'agent-two-token-edit-of-human' : 'agent-light-edit-of-human');
        });
        repo.edit(sid, rel, cur, { ts: at(1 + round), tool: 'Edit' });
      }
      repo.commit('agent: tidy profile module', at(5));
    },
  },

  {
    id: 'S32',
    group: 'Agent edits of human code',
    name: 'Agent reverts to the person\'s text',
    description: 'A person wrote a 60 to 100 line file. In one session the agent changes six lines (one token each), keeps four other changes, and then reverts the six to the person\'s original text. Even seeds commit once after the revert, so the six lines are unchanged in git; odd seeds commit after the change and again after the revert. Truth: the reverted lines are `human` (tags `revert-net-zero`, `revert-committed`): the text is the person\'s. Debatable, mainly in the committed variant, where git blame shows the agent\'s revert commit as the origin. The four kept changes are `agent` (tag `kept-edit`).',
    run(repo, rng) {
      const rel = 'src/accounts/settings.js';
      const base = humanOf(repo, rng, randInt(rng, 60, 100));
      humanFile(repo, rel, base, BASE, 'settings module');
      const committed = rng() < 0.5;
      const sid = repo.sessionId('s32');
      repo.prompt(sid, 'Rename the settings keys, then undo that', at(0));
      const idx = shuffle(rng, nonTrivial(base));
      const changed = idx.slice(0, 6);
      const kept = idx.slice(6, 10);
      const withChange = base.map((l, i) => (changed.includes(i) ? fresh(lightEditText(rng, repo.used, l.text), 'agent', 'reverted-midway') : kept.includes(i) ? fresh(lightEditText(rng, repo.used, l.text), 'agent', 'kept-edit') : l));
      repo.edit(sid, rel, withChange, { ts: at(1), tool: 'Edit' });
      if (committed) repo.commit('agent: rename settings keys', at(2));
      const reverted = withChange.map((l, i) => (changed.includes(i) ? { ...base[i], tag: committed ? 'revert-committed' : 'revert-net-zero' } : l));
      repo.edit(sid, rel, reverted, { ts: at(10), tool: 'Edit' });
      repo.commit('agent: keep four settings changes', at(12));
    },
  },

  {
    id: 'S33',
    group: 'Agent edits of human code',
    name: 'Agent overwritten by a later agent session',
    description: 'Session 1 writes a 40 to 70 line file. Session 2 (an hour later) lightly changes eight of its lines and rewrites five. Session 3 (another hour later) changes four untouched lines lightly, rewrites two of session 2\'s rewrites again, and restores three of session 2\'s light edits to session 1\'s exact text. Truth: every line is `agent`; the credited session is the one that last wrote that text (so a restored line belongs to session 3). Tags `untouched`, `overwritten-light`, `overwritten-rewrite`, `restored`. Debatable for `restored`: session 1 wrote the same text first.',
    run(repo, rng) {
      const rel = 'src/queue/worker.js';
      const s1 = repo.sessionId('s33');
      repo.prompt(s1, 'Write the queue worker', at(0));
      const v1 = agentOf(repo, rng, randInt(rng, 40, 70));
      repo.edit(s1, rel, v1, { ts: at(1) });
      repo.commit('agent: queue worker', at(2));
      const idx = shuffle(rng, nonTrivial(v1));
      const light2 = idx.slice(0, 8), rewrite2 = idx.slice(8, 13), light3 = idx.slice(13, 17);
      const s2 = repo.sessionId('s33');
      repo.prompt(s2, 'Make the queue worker retry', at(60));
      const v2 = v1.map((l, i) => {
        if (light2.includes(i)) return fresh(lightEditText(rng, repo.used, l.text), 'agent', 'overwritten-light');
        if (rewrite2.includes(i)) return fresh(rewriteText(rng, repo.used, l.text), 'agent', 'overwritten-rewrite');
        return l;
      });
      repo.edit(s2, rel, v2, { ts: at(61), tool: 'Edit' });
      repo.commit('agent: retries', at(62));
      const s3 = repo.sessionId('s33');
      repo.prompt(s3, 'Clean up the queue worker', at(120));
      const v3 = v2.map((l, i) => {
        if (light2.slice(0, 3).includes(i)) return fresh(v1[i].text, 'agent', 'restored');
        if (rewrite2.slice(0, 2).includes(i)) return fresh(rewriteText(rng, repo.used, l.text), 'agent', 'overwritten-rewrite');
        if (light3.includes(i)) return fresh(lightEditText(rng, repo.used, l.text), 'agent', 'overwritten-light');
        return l;
      });
      repo.edit(s3, rel, v3, { ts: at(121), tool: 'Edit' });
      repo.commit('agent: cleanup', at(122));
      // untouched lines keep session 1; label them for grouping
      repo.setTruth(rel, v3.map((l) => (l.tag ? l : tag(l, 'untouched'))));
    },
  },
];
