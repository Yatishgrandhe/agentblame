# Attribution accuracy benchmark

This benchmark measures how often `agentblame` gets the author of a line right
on controlled, synthetic histories. It is produced by `npm run bench` (development
seeds) and `node bench/run.js --heldout` (held-out seeds), both in `bench/run.js`.
Raw numbers are in `bench/results.json` (development) and `bench/results.heldout.json`
(held-out). Pre-change numbers for both splits are in `bench/results.before.json`.

Last development run: 2026-11-26T16:12:09.701Z, 20 seeds per scenario, 132.2 s.

## Methodology

**Two splits.** The development split (seeds 0 + 1000 * (scenario + 1) + k + 1, k = 0..19) is the only split used
to design and tune the tool. The held-out split (seeds 1000000 plus the same formula) shares no seed
with it. Held-out numbers are reported once per change, after tuning is finished.

**Bootstrap confidence intervals.** Every precision, recall, kind-accuracy and
human-as-AI figure has a 95% percentile interval from 1000 bootstrap resamples. A
resample draws each scenario's 20 seeds with replacement and recomputes the metric from
the pooled counts. The overall interval is computed from the same resamples, pooling
all scenarios. The PRNG seed is fixed (20260601), so intervals reproduce exactly. A
seed is the unit of resampling, so intervals reflect variation across generated
repositories, not variation within one file.

## What is measured

For every line of every file in the test repos, the benchmark knows what really
wrote it (an agent edit, an agent edit a person later lightly changed, or a
person). It then runs the public API (`loadContext` and `attributeFile`) and
compares the predicted kind with the truth. Blank lines, lone braces, `else {`
and `return;` are excluded from every number.

- **Precision**: of the lines predicted `agent` or `modified`, the share that were really written by an agent (agent or modified).
- **Recall**: of the lines an agent really wrote, the share predicted `agent` or `modified`.
- **Kind accuracy**: the share of lines whose predicted kind exactly equals the truth (`agent`, `modified` or `human`). A prediction of `unknown` or `trivial` counts as wrong here.
- **Human as AI**: lines a person wrote that were predicted `agent` or `modified`, divided by all lines a person wrote.

Overall numbers pool the counts of all scenarios and seeds. They are not averages of scenario rates.

## How the data is built

- Each seed gets a fresh temporary git repository and a fresh temporary transcript
  directory. Both are deleted afterward.
- Every transcript line uses the shape read by `src/sources/claude.js`: user prompts,
  assistant `tool_use` blocks for `Edit`, `Write` and `Bash`, and tool results. Results carry a
  `toolUseResult` with `structuredPatch` (or `type: "create"` for new files), computed
  from a real line diff of the before and after text. Scenario S4 omits `toolUseResult`. Scenario S10 writes its file with a Bash heredoc and returns a plain result.
- Files are written to disk at the simulated time, and each change is committed
  with `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE`. The session clock starts at
  2026-06-01T09:00Z and advances by minutes. Pre-session human code is committed
  on 2026-05-30 and the coverage anchor on 2026-05-27.
- Code lines come from word lists and templates in JavaScript and Python style,
  15 to 60 characters, roughly 15% trivial. Within a repo, generated lines are
  unique unless a scenario deliberately repeats them (S9).
- Ground truth: agent-written lines are `agent`. Lines a person lightly edited are
  `modified` (one identifier or literal changed). Lines a person fully rewrote are
  `human` (the harness checks that the new line shares less than half its trigrams with
  the old one, using its own measure, not the tool's). Formatting changes keep the label.

### Coverage anchor

Every scenario repo first gets an unrelated agent session five days before the
session. It writes `scripts/env-check.js`. That file is **excluded from scoring**.
Its only purpose is to make transcript coverage start before the human-written
files. Without it, every human line committed before the session is reported as
`unknown`, the tool's label for lines that predate all transcripts. See the
sensitivity section below for the effect.

## Scenarios

- **S1 New file.** An agent writes a new 40 to 120 line file in one session. Nothing is edited afterward.
- **S2 Edit inside human code.** A person wrote the file two days before the session. The agent then replaces or inserts 3 to 12 lines in two or three places.
- **S3 Whole-file rewrite.** The agent rewrites a person's file with a single Write call, changing about 30% of its non-blank lines. The transcript has the full structured diff.
- **S4 Old transcript format.** Same as the whole-file rewrite, but the transcript has no structured diff, so attribution must use the tool input and git history.
- **S5 Human edits after the agent.** The agent writes a file. A person then lightly edits 30% of those lines and fully rewrites 10% of them.
- **S6 Formatter run.** The agent writes a file. Then a formatter re-indents it, swaps quote styles and toggles semicolons on every line. Formatting alone does not change who wrote a line.
- **S7 Squashed history.** Three agent sessions make three commits. The history is then squashed into one commit dated later. A two-day-old human base file is included.
- **S8 Moved code.** The agent writes a file. A person moves an 8 to 15 line block into a new file and adds a few lines of their own. The moved lines keep their original author.
- **S9 Look-alike lines.** Human files written before the session contain lines identical to lines the agent later writes in a different file, plus common lines such as return result. Human lines must stay human.
- **S10 Shell-created file.** The agent creates a new 40 to 120 line file with a Bash heredoc (`cat > path <<'EOF'`) instead of the Write tool. The tool result is a plain success with no structured diff, so the file has to be found from the command text. Nothing is edited afterward.

## Results

### Development split (20 seeds per scenario, 95% bootstrap CI)

| Scenario | Lines | Precision | Recall | Kind accuracy | Human as AI |
|---|---:|---:|---:|---:|---:|
| S1 New file | 1264 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a |
| S2 Edit inside human code | 1586 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S3 Whole-file rewrite | 1666 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S4 Old transcript format | 1631 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S5 Human edits after the agent | 1469 | 99.8% (99.4%–100.0%) | 91.3% (89.9%–92.7%) | 92.0% (90.7%–93.3%) | 2.0% (0.0%–5.2%) |
| S6 Formatter run | 1337 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a |
| S7 Squashed history | 2679 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S8 Moved code | 1611 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S9 Look-alike lines | 3141 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S10 Shell-created file | 1317 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a |
| **Overall** | 17701 | 100.0% (99.9%–100.0%) | 99.0% (98.8%–99.2%) | 99.3% (99.2%–99.5%) | 0.05% (0.0%–0.14%) |

### Held-out split (20 seeds per scenario, 95% bootstrap CI)

| Scenario | Lines | Precision | Recall | Kind accuracy | Human as AI |
|---|---:|---:|---:|---:|---:|
| S1 New file | 1282 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a |
| S2 Edit inside human code | 1758 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S3 Whole-file rewrite | 1581 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S4 Old transcript format | 1458 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S5 Human edits after the agent | 1425 | 99.9% (99.7%–100.0%) | 90.8% (89.5%–92.1%) | 91.6% (90.5%–92.8%) | 0.70% (0.0%–2.2%) |
| S6 Formatter run | 1333 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a |
| S7 Squashed history | 2768 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S8 Moved code | 1708 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S9 Look-alike lines | 3159 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| S10 Shell-created file | 1382 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a |
| **Overall** | 17854 | 100.0% (100.0%–100.0%) | 99.0% (98.9%–99.2%) | 99.3% (99.2%–99.5%) | 0.02% (0.0%–0.05%) |

Generated 2026-11-26T16:14:20.677Z, 71.4 s. Seeds 1000000 + 1000 * (scenario + 1) + k + 1, k = 0..19.

## Before and after

The attempted token rule (below) was reverted after the held-out check, so the
shipped code is the code measured as "before". The tables here should show identical
numbers. They are regenerated from the runs to confirm that.

### Development split

| Scenario | Precision (before → after) | Recall (before → after) | Kind accuracy (before → after) | Human as AI (before → after) |
|---|---:|---:|---:|---:|
| S1 New file | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | n/a → n/a |
| S2 Edit inside human code | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S3 Whole-file rewrite | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S4 Old transcript format | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S5 Human edits after the agent | 99.8% (99.4%–100.0%) → 99.8% (99.4%–100.0%) | 91.3% (89.9%–92.7%) → 91.3% (89.9%–92.7%) | 92.0% (90.7%–93.3%) → 92.0% (90.7%–93.3%) | 2.0% (0.0%–5.2%) → 2.0% (0.0%–5.2%) |
| S6 Formatter run | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | n/a → n/a |
| S7 Squashed history | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S8 Moved code | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S9 Look-alike lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S10 Shell-created file | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | n/a → n/a |
| **Overall** | 100.0% (99.9%–100.0%) → 100.0% (99.9%–100.0%) | 99.0% (98.8%–99.2%) → 99.0% (98.8%–99.2%) | 99.3% (99.2%–99.5%) → 99.3% (99.2%–99.5%) | 0.05% (0.0%–0.14%) → 0.05% (0.0%–0.14%) |

### Held-out split

| Scenario | Precision (before → after) | Recall (before → after) | Kind accuracy (before → after) | Human as AI (before → after) |
|---|---:|---:|---:|---:|
| S1 New file | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | n/a → n/a |
| S2 Edit inside human code | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S3 Whole-file rewrite | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S4 Old transcript format | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S5 Human edits after the agent | 99.9% (99.7%–100.0%) → 99.9% (99.7%–100.0%) | 90.8% (89.5%–92.1%) → 90.8% (89.5%–92.1%) | 91.6% (90.5%–92.8%) → 91.6% (90.5%–92.8%) | 0.70% (0.0%–2.2%) → 0.70% (0.0%–2.2%) |
| S6 Formatter run | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | n/a → n/a |
| S7 Squashed history | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S8 Moved code | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S9 Look-alike lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S10 Shell-created file | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | n/a → n/a |
| **Overall** | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 99.0% (98.9%–99.2%) → 99.0% (98.9%–99.2%) | 99.3% (99.2%–99.5%) → 99.3% (99.2%–99.5%) | 0.02% (0.0%–0.05%) → 0.02% (0.0%–0.05%) |

Before = the code before this work (`bench/results.before.json`). After = the shipped code.

## The attempted token rule (rejected)

Trigram Dice misses short lines with one changed identifier. That is the S5 recall
gap. A token-level rule was tried as a second route to a fuzzy match: lines are split into
tokens at identifier, number, string and operator boundaries, and token similarity is
`1 − (token edit distance / longer token count)`. The rule also required at least 4
tokens per line, and for lines under 8 tokens a single substituted token. The same-file
and time rules were unchanged. It is recorded in `bench/results.rejected-token-rule.json`.

1. **Development, specified floor 0.75.** S5 recall 91.3% → 100.0%, but S5 human-as-AI
   2.0% → 14.2% (interval 8.1–20.9%), and overall human-as-AI 0.05% → 0.36%. Failed the
   development gate, so the floor was not used.
2. **Development, floor 0.85.** Chosen on development seeds, after a small screen on S5
   only (floors 0.75 to 0.90, minimum tokens 4 to 6). S5 recall 91.3% → 94.9%, S5
   human-as-AI 2.0% → 4.0%. Every point estimate fell inside the before interval, so it passed the gate.
3. **Held-out, floor 0.85, run once.** S5 recall 90.8% → 94.5%, but S5 precision
   99.91% → 99.67% (below the before interval's lower bound), S5 human-as-AI 0.70% →
   2.80% (above its upper bound, 2.19%), and overall human-as-AI 0.02% → 0.07% (above
   its upper bound, 0.05%). Failed the gate, so the change was reverted.

Why it fails: the false positives are human full rewrites that differ from some agent
line in the same file by one identifier or literal. A light edit has the same shape,
so no token-count threshold separates them on this data. The synthetic generator uses a
small vocabulary of templates, which probably makes such neighbours more common than
in real code. That is a caveat on the size of the effect, not a reason the rule would
pass on real code.

Before → rejected token rule. Not shipped.

| Split | Scenario | Precision | Recall | Kind accuracy | Human as AI |
|---|---|---:|---:|---:|---:|
| Development, floor 0.85 | S5 Human edits after the agent | 99.8% (99.4%–100.0%) → 99.5% (99.1%–99.9%) | 91.3% (89.9%–92.7%) → 94.9% (93.9%–96.0%) | 92.0% (90.7%–93.3%) → 95.0% (94.0%–96.1%) | 2.0% (0.0%–5.2%) → 4.0% (0.72%–7.8%) |
| Development, floor 0.85 | **Overall** | 100.0% (99.9%–100.0%) → 100.0% (99.9%–100.0%) | 99.0% (98.8%–99.2%) → 99.4% (99.3%–99.6%) | 99.3% (99.2%–99.5%) → 99.6% (99.5%–99.7%) | 0.05% (0.0%–0.14%) → 0.10% (0.02%–0.21%) |
| Held-out, floor 0.85 | S5 Human edits after the agent | 99.9% (99.7%–100.0%) → 99.7% (99.4%–99.9%) | 90.8% (89.5%–92.1%) → 94.5% (93.3%–95.6%) | 91.6% (90.5%–92.8%) → 94.7% (93.6%–95.8%) | 0.70% (0.0%–2.2%) → 2.8% (0.71%–5.1%) |
| Held-out, floor 0.85 | **Overall** | 100.0% (100.0%–100.0%) → 100.0% (99.9%–100.0%) | 99.0% (98.9%–99.2%) → 99.4% (99.3%–99.6%) | 99.3% (99.2%–99.5%) → 99.6% (99.5%–99.7%) | 0.02% (0.0%–0.05%) → 0.07% (0.02%–0.13%) |

Percentages are shown for readability; the JSON files hold the same values as fractions.
S1 and S6 have no person-written lines in the scored files, so "Human as AI" is not defined (n/a).
In S6 the formatter rewrites the agent's lines, and the person's contribution is formatting only.

## Unknown lines

Lines predicted `unknown` are not counted as AI, so they never add to precision,
recall or human-as-AI. They do count as wrong in kind accuracy, because the
truth for person-written lines is `human`. Share of evaluated lines predicted
`unknown` (overall): development 0.0%, held-out 0.0%.

## Sensitivity: without the coverage anchor

The same development run with no anchor session. Human files predate all transcripts, so
their lines fall into `unknown`. The numbers are from the same code as the development results above.

| Scenario | Kind accuracy | Human as AI | Lines predicted `unknown` |
|---|---:|---:|---:|
| S1 New file | 100.0% | n/a | 0.0% |
| S2 Edit inside human code | 18.7% | 0.0% | 81.3% |
| S3 Whole-file rewrite | 30.0% | 0.0% | 70.0% |
| S4 Old transcript format | 30.0% | 0.0% | 70.0% |
| S5 Human edits after the agent | 92.0% | 2.0% | 0.0% |
| S6 Formatter run | 100.0% | n/a | 0.0% |
| S7 Squashed history | 84.3% | 0.0% | 15.7% |
| S8 Moved code | 100.0% | 0.0% | 0.0% |
| S9 Look-alike lines | 51.3% | 0.0% | 48.7% |
| S10 Shell-created file | 100.0% | n/a | 0.0% |
| **Overall** | 68.0% | 0.05% | 31.3% |

## Caveats

- **Synthetic data.** Code lines are generated from templates and word lists, not
  taken from real projects. Real code has more repeated idioms, so both false
  matches and missed matches may differ in practice.
- **Transcripts are written by the harness.** They follow the schema
  `src/sources/claude.js` reads, not logs from real Claude Code sessions. If the real
  format differs in ways not covered here, real results will differ.
- **One model name, one edit style.** Every edit says `claude-sonnet-5-5`. Attribution
  does not read the model, but the edit patterns are simple (single-file, one tool
  call per change, no subagents, no MultiEdit). The only Bash writes are the heredoc
  file creations in S10.
- **Human edits are simulated.** Light edits rename or change one token. Full
  rewrites are random lines. Real human edits are usually larger or more mixed.
- **Small samples.** Each scenario has 20 seeds and 40 to 120 line files. The
  bootstrap intervals show seed-level variation; per-scenario intervals are wide.
- **The anchor is a design choice.** It makes pre-session human lines classifiable.
  Run `node bench/run.js --sensitivity` to see results without it (about twice the runtime).
- **One change was tried and rejected.** The token rule was designed after seeing S5
  fail on development seeds. The specified floor (0.75) failed the development gate. A
  floor of 0.85, chosen on development seeds, passed development and failed on the
  held-out split, which is the fair test. It was reverted, so the shipped code is unchanged.

## Reproduce

```sh
npm run bench                 # development split
node bench/run.js --heldout   # held-out split
```

Each run rewrites its results file and this document. Runtime is about 133 s per split on the machine that produced it.
