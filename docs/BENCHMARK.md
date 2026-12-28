# Attribution accuracy benchmark

This benchmark measures how often `agentblame` gets the author of a line right
on controlled, synthetic histories. It is produced by `npm run bench` (development
seeds) and `node bench/run.js --heldout` (held-out seeds), both in `bench/run.js`.
Raw numbers are in `bench/results.json` (development) and `bench/results.heldout.json`
(held-out). Pre-change numbers for both splits are in `bench/results.before.json`.

Last development run: 2026-12-28T15:38:50.917Z, 20 seeds per scenario, 83.1 s.

## Methodology

**Two splits.** The development split (seeds 0 + 1000 * (scenario + 1) + k + 1, k = 0..19) is the only split used
to design and tune the tool. The held-out split (seeds 1000000 plus the same formula) shares no seed
with it. Held-out numbers are reported once per change, after tuning is finished, and
only as totals (no error lists), so there is nothing to tune on.

**Bootstrap confidence intervals.** Every precision, recall, kind-accuracy,
human-as-AI and session-accuracy figure has a 95% percentile interval from 1000 bootstrap resamples. A
resample draws each scenario's 20 seeds with replacement and recomputes the metric from
the pooled counts. S1–S10 and the hard cases are resampled separately (PRNG seeds 20260601 and 20260602),
so the S1–S10 intervals do not depend on how many hard cases exist; the all-scenario
interval adds the two groups' resampled counts. A seed is the unit of resampling, so
intervals reflect variation across generated repositories, not variation within one file.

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
- **Wrong session**: among agent-written lines the harness knows the session of and the tool credits to an agent, how many are credited to a different session than the one that wrote them ("x of y"). Scenarios whose truth does not record sessions show –.

Overall numbers pool the counts of all scenarios and seeds. They are not averages of scenario rates.
"Overall S1–S10" is the original set, comparable with earlier runs; "Overall hard cases" is S11 and up.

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
- The hard cases run real git: `git mv`, `git rebase`, a scripted `git rebase -i`,
  `git commit --amend`, `git merge --squash`, branches and fast-forward merges. The harness checks
  after every build that each file on disk equals the recorded ground truth, and stops if it does not.
- Code lines come from word lists and templates in JavaScript and Python style,
  15 to 60 characters, roughly 15% trivial. Within a repo, generated lines are
  unique unless a scenario deliberately repeats them (S9 and the look-alike cases).
  The formatter scenarios add long calls, imports and object literals and format them
  with a small deterministic formatter in `bench/format.js` (prettier-like at 80 columns, black-like at 88).
- Ground truth: agent-written lines are `agent`. Lines a person lightly edited are
  `modified` (one identifier or literal changed; with several edits, `modified` while the harness
  trigram Dice similarity to the old line is at least 0.5). Lines a person fully rewrote are
  `human` (the harness checks that the new line shares less than half its trigrams with
  the old one, using its own measure, not the tool's). Reformatting (wrapping, joining,
  splitting, sorting, re-indenting) keeps the label. Moving a line keeps the label of whoever wrote the text.
  Truth lines carry a tag naming the reason, and agent lines the session that wrote them.
  Debatable rules are marked "Debatable" in the scenario text below.

### Coverage anchor

Every scenario repo first gets an unrelated agent session five days before the
session. It writes `scripts/env-check.js`. That file is **excluded from scoring**.
Its only purpose is to make transcript coverage start before the human-written
files. Without it, every human line committed before the session is reported as
`unknown`, the tool's label for lines that predate all transcripts. See the
sensitivity section below for the effect.

## Scenarios

**Original**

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

**Moved code**

- **S11 Block moved into an existing file.** An agent writes a 60 to 100 line file. A person then moves a 6 to 14 line block of it into a different file that already exists (written by a person before the session) and commits. The moved lines stay `agent` (tag `moved-block`).
- **S12 Small move, 1 or 2 lines.** An agent writes a 50 to 90 line file. A person moves three separate pieces of it, each 1 or 2 consecutive non-trivial lines, into an existing human file. Tags `moved-1`, `moved-2`. The lines stay `agent`.
- **S13 Move of exactly two non-trivial lines.** An agent writes a file with three planted chunks, each with exactly two non-trivial lines and one or two trivial lines (`}` or `});`) around or between them. A person moves each chunk into an existing human file. The chunk is 3 or 4 physical lines but only 2 non-trivial ones. Tag `moved-2nt`. The lines stay `agent`.
- **S14 Moved, re-indented and one identifier renamed.** An agent writes a 60 to 100 line file. A person moves an 8 to 14 line block into a new file, indents every line by two spaces and renames the identifier that occurs most often in the block. Lines containing it are `modified` (tag `moved-reindent-renamed`), the others stay `agent` (tag `moved-reindent`). Two human lines wrap the block.
- **S15 File renamed with git mv, then lightly edited.** An agent writes a 40 to 100 line file and commits it. A person runs `git mv` to another directory, lightly edits 15% of the lines (`modified`, tag `renamed-edited`), fully rewrites 5% (`human`) and adds three lines of their own, in one commit. Untouched lines stay `agent` (tag `renamed-file`).
- **S16 Agent splits human code into a new file.** A person wrote a 50 to 80 line file before the session. The agent creates a new file that contains an 8 to 14 line block taken from it (plus a few lines of its own) and edits the old file to drop the block. One commit. The moved lines are still `human` (tag `agent-moved-human`); the agent's own new lines are `agent`. Debatable only in that the agent typed the lines again; the rule is that moving a person's text does not make it the agent's.

**Formatters**

- **S17 Formatter wraps long lines.** A file holds person-written lines from before the session with an agent block inserted into the middle. Both contain long call statements (over 80 characters, or over 88 in the Python variant). A formatter pass written for the benchmark (prettier-like at 80, black-like at 88, chosen per seed) wraps them. Wrapped agent lines stay `agent` (tag `wrapped`), wrapped person lines stay `human` (tag `wrapped-human`). Wrapped lines that are only punctuation are trivial.
- **S18 Formatter joins lines.** A file holds person-written lines from before the session with an agent block inserted. Both contain call statements that were wrapped over three to six lines (written to a 40 column limit). A formatter pass with a wider limit (80 for JavaScript, 88 for Python, chosen per seed) joins each statement into one line. The joined line keeps the author of the statement: `agent` (tag `joined`) or `human` (tag `joined-human`).
- **S19 Imports sorted.** A file starts with 6 to 8 person-written import lines. The agent adds 6 to 10 more imports at the end of the block and some body lines. A person runs an import sorter (by module path) over the block. No text changes; only the order. Authors are unchanged: tags `sorted` (agent) and `sorted-human`.
- **S20 One-line objects expanded.** A file holds person-written lines from before the session, with an agent block inserted. Both contain one-line object literals with three properties. A formatter rule expands every one into one property per line. Authors are unchanged: tags `expanded` (agent) and `expanded-human`. The closing `};` is trivial.

**Rebases**

- **S21 Rebase with much later committer dates.** On a feature branch two agent sessions and a person make three commits (agent creates A; a second session edits A and creates B; the person lightly edits 20% of B and adds three lines). Meanwhile a person commits an unrelated file to main. A real `git rebase main` replays the branch with committer dates three days later than the author dates; then main fast-forwards. Truth does not change: tags `rebased-agent`, `rebased-edited` (modified), `rebased-human`, `rebased-main-human`.
- **S22 Rebase puts a pre-session human commit on top.** A person commits work on a side branch before the session: ten lines inserted near the top of a shared file, and a new file with a 5-line block. The agent session then runs on main: it inserts lines near the bottom of the shared file that are one-token variants of five of the person's lines, and creates a file containing the same 5-line block. A real `git rebase main` then replays the person's commit with a committer date two days later than the session. Attribution uses max(author, committer), so the person's lines now look newer than the agent's. Truth: the person's lines stay `human` (tags `lookalike-fuzzy`, `lookalike-block`, `rebased-human`), the agent's are `agent`.
- **S23 Interactive rebase reorders commits.** History is three commits: an agent creates a file; a person inserts eight lines near the top of a shared file; a later agent session inserts lines near the bottom of that file (five of them one-token variants of the person's lines) and creates another file. A real `git rebase -i` reverses the three commits, which gives every commit a new committer date two days later. The final files are the same, and the person's lines were authored before the agent's. Truth is unchanged: person lines `human` (tags `reorder-lookalike`, `reorder-human`), agent lines `agent`.
- **S24 Commit amended by a person.** An agent writes a 40 to 80 line file and commits it. A person lightly edits 25% of the lines (`modified`, tag `amend-edited`), fully rewrites 10% (`human`), adds four lines, and runs `git commit --amend`. The author date stays at the agent's time and the committer date is two days later. Untouched lines are `agent` (tag `amend-agent`).

**Squash merges**

- **S25 Squash merge of a mixed branch.** A feature branch has four commits: the agent creates file A; a person creates file B and lightly edits 20% of A and rewrites 8%; a second agent session inserts lines into B and lightly changes three of the person's lines; a person appends four lines to A. A real `git merge --squash` puts all of it into one commit on main dated 90 minutes later. Tags `squash-agent`, `squash-edited` (modified), `squash-rewritten`, `squash-human`, `squash-agent-in-human` (agent lines in B).
- **S26 Squash merge that includes pre-session human work.** A feature branch starts with two person commits before the session: a 40 to 60 line file H and a file G with a 5-line block. The agent session then inserts into H six one-token variants of the person's lines and creates a file that contains the same 5-line block. The branch is squashed into main with a commit dated 90 minutes after the session started, so the person's lines now carry a date later than the agent's edits. Truth: the person's lines are `human` (tags `squash-presession-human`, `squash-lookalike-fuzzy`, `squash-lookalike-block`).
- **S27 Squash dated before some agent edits.** Three agent sessions work on a feature branch (a new file, an edit plus a second file, an edit plus a third file; the last at minute 50). A real `git merge --squash` puts the branch into one commit on main whose author and committer dates are minute 10 (a back-dated squash, as with `--date` of the first branch commit, or a skewed clock). Truth: every line is `agent` and credited to the session that wrote it (tag `squash-early-date`). Debatable how common such dates are; the rule applies because the lines were written by the agent whatever the commit says.

**Human edits of agent code**

- **S28 Realistic human edits of agent lines.** The agent writes a 50 to 80 line file with planted lines of the shapes people edit. A person then: renames the most common identifier everywhere it occurs, changes four conditions, adds an argument to four calls, extends four strings or comments, splits four statements over two lines, joins four pairs of lines into one, and deletes four lines while typing four similar ones elsewhere. Labels: renames, conditions, arguments and strings are light edits (`modified`, tags `renamed-ident`, `changed-condition`, `added-argument`, `extended-string`). A split or join is reformatting and stays `agent` (tags `split-line`, `joined-lines`). Debatable: the four typed-in similar lines (tag `deleted-then-similar`) are labelled `human` when their Dice similarity to the deleted line is in [0.5, 0.72), because the person typed a new line.
- **S29 Human edits of rising intensity.** The agent writes a 60 to 100 line file. A person changes 15% of the lines in one token, 15% in two, 10% in three, 5% in four, and fully rewrites 15%. Truth: one token is always `modified`; with more tokens the line is `modified` when the harness trigram Dice with the old line is at least 0.5 and `human` below that (tags `edit-k1` to `edit-k4`, `edit-k2-lowsim` and so on, `rewritten`). Debatable: a line changed in three tokens is still partly the agent's; 0.5 is the rule the benchmark already uses to call a rewrite human.
- **S30 Person rewrites most of an agent file.** The agent writes a 50 to 90 line file. A person rewrites 60% of its non-trivial lines wholly (new line, Dice below 0.5 to the old one, tag `rewritten`; `human`), deletes 10%, and leaves the rest alone (`agent`, tag `kept`). New lines come from the same generator as the agent's, so they resemble the neighbours.

**Agent edits of human code**

- **S31 Agent lightly changes a person's lines.** A person wrote a 60 to 100 line file before the session. The agent changes 8 to 15 of its lines in three edits, one token each, plus three lines in two tokens. Truth: the new line was written by the agent (`agent`, tags `agent-light-edit-of-human`, `agent-two-token-edit-of-human`), the other lines stay `human`.
- **S32 Agent reverts to the person's text.** A person wrote a 60 to 100 line file. In one session the agent changes six lines (one token each), keeps four other changes, and then reverts the six to the person's original text. Even seeds commit once after the revert, so the six lines are unchanged in git; odd seeds commit after the change and again after the revert. Truth: the reverted lines are `human` (tags `revert-net-zero`, `revert-committed`): the text is the person's. Debatable, mainly in the committed variant, where git blame shows the agent's revert commit as the origin. The four kept changes are `agent` (tag `kept-edit`).
- **S33 Agent overwritten by a later agent session.** Session 1 writes a 40 to 70 line file. Session 2 (an hour later) lightly changes eight of its lines and rewrites five. Session 3 (another hour later) changes four untouched lines lightly, rewrites two of session 2's rewrites again, and restores three of session 2's light edits to session 1's exact text. Truth: every line is `agent`; the credited session is the one that last wrote that text (so a restored line belongs to session 3). Tags `untouched`, `overwritten-light`, `overwritten-rewrite`, `restored`. Debatable for `restored`: session 1 wrote the same text first.

## Results

### Development split (20 seeds per scenario, 95% bootstrap CI)

| Scenario | Lines | Precision | Recall | Kind accuracy | Human as AI | Wrong session |
|---|---:|---:|---:|---:|---:|---:|
| S1 New file | 1264 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a | 0 of 1264 |
| S2 Edit inside human code | 1586 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 296 |
| S3 Whole-file rewrite | 1666 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 500 |
| S4 Old transcript format | 1631 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 490 |
| S5 Human edits after the agent | 1469 | 99.8% (99.4%–100.0%) | 91.3% (89.9%–92.7%) | 92.0% (90.7%–93.3%) | 2.0% (0.0%–5.2%) | 0 of 881 |
| S6 Formatter run | 1337 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a | – |
| S7 Squashed history | 2679 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 2256 |
| S8 Moved code | 1611 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 1454 |
| S9 Look-alike lines | 3141 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 1612 |
| S10 Shell-created file | 1317 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a | 0 of 1317 |
| S11 Block moved into an existing file | 2090 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 1423 |
| S12 Small move, 1 or 2 lines | 1884 | 100.0% (100.0%–100.0%) | 97.7% (97.0%–98.3%) | 98.5% (98.1%–98.9%) | 0.0% (0.0%–0.0%) | 0 of 1181 |
| S13 Move of exactly two non-trivial lines | 1757 | 100.0% (100.0%–100.0%) | 99.6% (99.0%–100.0%) | 99.8% (99.4%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 1068 |
| S14 Moved, re-indented and one identifier renamed | 1362 | 100.0% (100.0%–100.0%) | 96.4% (95.6%–97.0%) | 96.5% (95.7%–97.1%) | 0.0% (0.0%–0.0%) | 0 of 1274 |
| S15 File renamed with git mv, then lightly edited | 1265 | 99.8% (99.6%–100.0%) | 94.8% (93.4%–96.1%) | 95.2% (93.8%–96.4%) | 1.7% (0.0%–4.0%) | 0 of 1086 |
| S16 Agent splits human code into a new file | 1290 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 149 |
| S17 Formatter wraps long lines | 1350 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 598 |
| S18 Formatter joins lines | 794 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 333 |
| S19 Imports sorted | 776 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 291 |
| S20 One-line objects expanded | 1575 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 723 |
| S21 Rebase with much later committer dates | 1490 | 100.0% (100.0%–100.0%) | 98.4% (97.8%–99.0%) | 98.7% (98.3%–99.2%) | 0.0% (0.0%–0.0%) | 0 of 1151 |
| S22 Rebase puts a pre-session human commit on top | 2072 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 676 |
| S23 Interactive rebase reorders commits | 2382 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 1325 |
| S24 Commit amended by a person | 1009 | 99.8% (99.4%–100.0%) | 94.4% (93.2%–95.6%) | 95.1% (94.1%–96.2%) | 1.2% (0.0%–2.9%) | 0 of 792 |
| S25 Squash merge of a mixed branch | 1295 | 100.0% (100.0%–100.0%) | 95.5% (94.1%–96.8%) | 97.1% (96.2%–98.0%) | 0.0% (0.0%–0.0%) | 0 of 778 |
| S26 Squash merge that includes pre-session human work | 1804 | 76.6% (75.9%–77.4%) | 100.0% (100.0%–100.0%) | 89.6% (89.3%–90.0%) | 15.7% (15.0%–16.4%) | 0 of 614 |
| S27 Squash dated before some agent edits | 1781 | 100.0% (100.0%–100.0%) | 36.3% (34.0%–38.6%) | 36.3% (34.0%–38.5%) | n/a | 1 of 647 |
| S28 Realistic human edits of agent lines | 1534 | 99.9% (99.8%–100.0%) | 99.7% (99.5%–99.9%) | 99.2% (98.4%–99.7%) | 1.3% (0.0%–3.8%) | 0 of 1450 |
| S29 Human edits of rising intensity | 1468 | 99.3% (98.8%–99.8%) | 75.4% (73.2%–77.4%) | 81.1% (79.1%–83.0%) | 1.6% (0.56%–2.8%) | 0 of 829 |
| S30 Person rewrites most of an agent file | 1085 | 97.1% (95.6%–98.6%) | 100.0% (100.0%–100.0%) | 99.0% (98.5%–99.5%) | 1.5% (0.69%–2.3%) | 0 of 363 |
| S31 Agent lightly changes a person's lines | 1339 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 285 |
| S32 Agent reverts to the person's text | 1384 | 62.5% (52.6%–76.9%) | 100.0% (100.0%–100.0%) | 96.5% (94.7%–98.3%) | 3.7% (1.8%–5.7%) | 0 of 80 |
| S33 Agent overwritten by a later agent session | 937 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a | 0 of 937 |
| **Overall S1–S10** | 17701 | 100.0% (99.9%–100.0%) | 99.0% (98.8%–99.2%) | 99.3% (99.2%–99.5%) | 0.05% (0.0%–0.14%) | 0 of 10070 |
| **Overall hard cases (S11–S33)** | 33723 | 98.6% (98.5%–98.7%) | 91.6% (91.3%–91.9%) | 94.3% (94.1%–94.5%) | 1.8% (1.6%–2.0%) | 1 of 18053 |
| **Overall, all** | 51424 | 99.1% (99.0%–99.2%) | 94.4% (94.2%–94.6%) | 96.0% (95.9%–96.2%) | 1.3% (1.2%–1.5%) | 1 of 28123 |

### Held-out split (20 seeds per scenario, 95% bootstrap CI)

| Scenario | Lines | Precision | Recall | Kind accuracy | Human as AI | Wrong session |
|---|---:|---:|---:|---:|---:|---:|
| S1 New file | 1282 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a | 0 of 1282 |
| S2 Edit inside human code | 1758 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 290 |
| S3 Whole-file rewrite | 1581 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 476 |
| S4 Old transcript format | 1458 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 439 |
| S5 Human edits after the agent | 1425 | 99.9% (99.7%–100.0%) | 90.8% (89.5%–92.1%) | 91.6% (90.5%–92.8%) | 0.70% (0.0%–2.2%) | 0 of 853 |
| S6 Formatter run | 1333 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a | – |
| S7 Squashed history | 2768 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 2339 |
| S8 Moved code | 1708 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 1546 |
| S9 Look-alike lines | 3159 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 1598 |
| S10 Shell-created file | 1382 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a | 0 of 1382 |
| S11 Block moved into an existing file | 2033 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 1380 |
| S12 Small move, 1 or 2 lines | 1902 | 100.0% (100.0%–100.0%) | 97.5% (96.9%–98.2%) | 98.4% (98.0%–98.8%) | 0.0% (0.0%–0.0%) | 0 of 1169 |
| S13 Move of exactly two non-trivial lines | 1767 | 100.0% (100.0%–100.0%) | 99.6% (99.1%–100.0%) | 99.8% (99.4%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 1067 |
| S14 Moved, re-indented and one identifier renamed | 1500 | 100.0% (100.0%–100.0%) | 96.4% (95.8%–97.0%) | 96.5% (95.9%–97.1%) | 0.0% (0.0%–0.0%) | 0 of 1408 |
| S15 File renamed with git mv, then lightly edited | 1355 | 99.8% (99.4%–100.0%) | 95.8% (94.8%–96.8%) | 95.9% (94.7%–97.0%) | 2.5% (0.0%–6.3%) | 0 of 1181 |
| S16 Agent splits human code into a new file | 1288 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 146 |
| S17 Formatter wraps long lines | 1409 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 629 |
| S18 Formatter joins lines | 780 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 99.9% (99.6%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 323 |
| S19 Imports sorted | 786 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 292 |
| S20 One-line objects expanded | 1566 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 712 |
| S21 Rebase with much later committer dates | 1501 | 100.0% (100.0%–100.0%) | 98.7% (98.0%–99.3%) | 98.9% (98.4%–99.5%) | 0.0% (0.0%–0.0%) | 0 of 1169 |
| S22 Rebase puts a pre-session human commit on top | 2121 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 681 |
| S23 Interactive rebase reorders commits | 2316 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 1283 |
| S24 Commit amended by a person | 1111 | 99.9% (99.7%–100.0%) | 90.7% (89.5%–91.9%) | 92.1% (91.1%–93.0%) | 0.56% (0.0%–1.7%) | 0 of 845 |
| S25 Squash merge of a mixed branch | 1261 | 99.9% (99.6%–100.0%) | 94.7% (93.8%–95.8%) | 96.8% (96.0%–97.5%) | 0.20% (0.0%–0.62%) | 0 of 712 |
| S26 Squash merge that includes pre-session human work | 1819 | 76.2% (75.1%–77.4%) | 100.0% (100.0%–100.0%) | 89.4% (88.7%–90.2%) | 16.0% (14.6%–17.3%) | 0 of 615 |
| S27 Squash dated before some agent edits | 1870 | 100.0% (100.0%–100.0%) | 36.7% (34.7%–38.6%) | 36.6% (34.6%–38.5%) | n/a | 2 of 686 |
| S28 Realistic human edits of agent lines | 1605 | 99.9% (99.8%–100.0%) | 100.0% (100.0%–100.0%) | 99.9% (99.8%–100.0%) | 1.3% (0.0%–3.8%) | 0 of 1525 |
| S29 Human edits of rising intensity | 1353 | 99.5% (99.0%–99.9%) | 76.1% (74.3%–78.0%) | 81.7% (80.3%–83.1%) | 1.2% (0.30%–2.2%) | 0 of 776 |
| S30 Person rewrites most of an agent file | 1105 | 97.1% (95.5%–98.6%) | 100.0% (100.0%–100.0%) | 99.0% (98.4%–99.5%) | 1.5% (0.70%–2.4%) | 0 of 368 |
| S31 Agent lightly changes a person's lines | 1378 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) | 0 of 299 |
| S32 Agent reverts to the person's text | 1358 | 62.5% (52.6%–76.9%) | 100.0% (100.0%–100.0%) | 96.5% (94.5%–98.4%) | 3.8% (1.7%–5.9%) | 0 of 80 |
| S33 Agent overwritten by a later agent session | 918 | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | n/a | 0 of 918 |
| **Overall S1–S10** | 17854 | 100.0% (100.0%–100.0%) | 99.0% (98.9%–99.2%) | 99.3% (99.2%–99.5%) | 0.02% (0.0%–0.05%) | 0 of 10205 |
| **Overall hard cases (S11–S33)** | 34102 | 98.6% (98.4%–98.8%) | 91.5% (91.2%–91.8%) | 94.2% (94.0%–94.4%) | 1.8% (1.6%–2.1%) | 2 of 18264 |
| **Overall, all** | 51956 | 99.1% (99.1%–99.2%) | 94.3% (94.1%–94.5%) | 96.0% (95.8%–96.1%) | 1.3% (1.1%–1.5%) | 2 of 28469 |

Generated 2026-12-28T15:36:44.510Z, 42.1 s. Seeds 1000000 + 1000 * (scenario + 1) + k + 1, k = 0..19. Only totals are kept for this split: no error lists or examples, so it cannot be tuned on.

## Where it goes wrong (development split)

Every line whose predicted kind differs from the truth, grouped by scenario, truth → predicted,
match type (how the tool matched it; `-` means no match) and the tag the harness put on the truth
line, ranked by lines wrong. "of N" is the number of lines with that truth and tag, so the rate is
the share of that kind of line that went wrong. A group "(wrong session)" is a line with the right
kind but credited to a different agent session than the one that wrote it. Examples are synthetic.
The 29 largest of 29 groups:

1. **S27** agent → human, match `-`, tag `squash-early-date`: **1134** lines of 1781 (63.7%), in 20 of 20 seeds
   - ``function renderProfile(sessionCount, batchCount) {``
   - ``sessionIds.index = normalizeReport(batchMap);``
   - ``function renderEntry(tokenList, invoiceCount) {``
2. **S5** modified → human, match `-`, tag `-`: **115** lines of 440 (26.1%), in 20 of 20 seeds
   - ``for price in profileIds:``
   - ``if (routeMap.index > 175) {``
   - ``# empty per after profile``
3. **S29** modified → human, match `-`, tag `edit-k2`: **114** lines of 174 (65.5%), in 20 of 20 seeds
   - ``let order = routeIds.score || 233;``
   - ``const route = score(route.index);``
   - ``# before ledger hint legacy before``
4. **S26** human → agent, match `moved`, tag `squash-lookalike-block`: **100** lines of 100 (100.0%), in 20 of 20 seeds
   - ``queue = validate_queue(session, 258)``
   - ``recordIds.owner = parseProfile(cart);``
   - ``const metricIds = flushReport(tokenIds.limit);``
5. **S26** human → modified, match `fuzzy`, tag `squash-lookalike-fuzzy`: **87** lines of 120 (72.5%), in 20 of 20 seeds
   - ``const reportCount = computeLedger(metricList.index);`` (agent's line: ``const reportCount = computeLedger(ledger.index);``)
   - ``return tokenMap[5]`` (agent's line: ``return tokenMap[806]``)
   - ``def load_profile(cacheIds, report):`` (agent's line: ``def cache(cacheIds, report):``)
6. **S29** modified → human, match `-`, tag `edit-k3`: **77** lines of 88 (87.5%), in 20 of 20 seeds
   - ``for (const price of ledgerList.owner) {``
   - ``cacheMap.limit = limit(invoiceIds);``
   - ``if size.route is None:``
7. **S15** modified → human, match `-`, tag `renamed-edited`: **59** lines of 182 (32.4%), in 19 of 20 seeds
   - ``if label.total is None:``
   - ``# batch legacy refresh``
   - ``return orderList.count * 8;``
8. **S29** modified → human, match `-`, tag `edit-k1`: **53** lines of 219 (24.2%), in 19 of 20 seeds
   - ``if (order.count > 275) {``
   - ``if (cart.score > 331) {``
   - ``for invoice in profile:``
9. **S32** human → agent, match `exact`, tag `revert-committed`: **48** lines of 48 (100.0%), in 8 of 20 seeds
   - ``const batchMap = 'values-cart';``
   - ``let invoiceList = recordCount.limit || 738;``
   - ``let profileCount = metricList.limit || 91;``
10. **S24** modified → human, match `-`, tag `amend-edited`: **47** lines of 236 (19.9%), in 19 of 20 seeds
   - ``for total in session:``
   - ``return metric[8]``
   - ``const token = limit(cache.count);``
11. **S14** modified → human, match `-`, tag `moved-reindent-renamed`: **38** lines of 38 (100.0%), in 20 of 20 seeds
   - ``# applyV2 defaults empty defaults once``
   - ``const orderCount = 'retry-ledgerV2';``
   - ``function buildReport(ledgerV2, ledgerCount) {``
12. **S25** modified → human, match `-`, tag `squash-edited`: **37** lines of 143 (25.9%), in 17 of 20 seeds
   - ``return batchIds.record * 7;``
   - ``return record[4]``
   - ``return total[3]``
13. **S29** modified → human, match `-`, tag `edit-k4`: **27** lines of 29 (93.1%), in 16 of 20 seeds
   - ``// values refresh after session queue metric``
   - ``# record per per defaults widget``
   - ``const invoice = indexWidget(owner.limit);``
14. **S12** agent → human, match `-`, tag `moved-1`: **26** lines of 30 (86.7%), in 18 of 20 seeds
   - ``queueMap = validate_order(tokenList, 236)``
   - ``const cartIds = 'before-record';``
   - ``return orderCount.region * 20;``
15. **S21** modified → human, match `-`, tag `rebased-edited`: **19** lines of 81 (23.5%), in 12 of 20 seeds
   - ``# retry after ledger``
   - ``// request stale stale invoice``
   - ``if record.entry is None:``
16. **S30** human → modified, match `fuzzy`, tag `rewritten`: **11** lines of 722 (1.5%), in 8 of 20 seeds
   - ``for cacheMap in routeList:`` (agent's line: ``for cacheMap in queueList:``)
   - ``if cache.region is None:`` (agent's line: ``if cacheList.region is None:``)
   - ``# drop fallback fallback`` (agent's line: ``# drop fallback skip apply``)
17. **S14** agent → human, match `-`, tag `moved-reindent`: **10** lines of 147 (6.8%), in 6 of 20 seeds
   - ``sessionIds.owner = buildInvoice(batch);``
   - ``function normalizeBatch(cartCount, cart) {``
   - ``for tokenList in profileMap:``
18. **S28** agent → modified, match `fuzzy`, tag `split-line`: **8** lines of 160 (5.0%), in 5 of 20 seeds
   - ``parseBatch(orderList, cartMap);`` (agent's line: ``const invoiceList = parseBatch(orderList, cartMap);``)
   - ``loadBatch(invoiceList, cartMap);`` (agent's line: ``const invoiceList = loadBatch(invoiceList, cartMap);``)
   - ``mergeBatch(orderList, ledgerList);`` (agent's line: ``const ledgerList = mergeBatch(orderList, ledgerList);``)
19. **S13** agent → human, match `-`, tag `moved-2nt`: **4** lines of 120 (3.3%), in 2 of 20 seeds
   - ``if (queueMap.region > 806) {``
   - ``return invoiceList[8]``
   - ``# before drop keep before``
20. **S28** agent → human, match `-`, tag `split-line`: **4** lines of 160 (2.5%), in 4 of 20 seeds
   - ``const invoiceList =``
   - ``const invoiceList =``
   - ``const ledgerList =``
21. **S29** human → modified, match `fuzzy`, tag `rewritten`: **4** lines of 219 (1.8%), in 4 of 20 seeds
   - ``return entry[2]`` (agent's line: ``return entry[0]``)
   - ``return routeCount[0]`` (agent's line: ``return routeCount[2]``)
   - ``# retry stale timeout`` (agent's line: ``# stale timeout timeout``)
22. **S5** human → modified, match `fuzzy`, tag `-`: **3** lines of 148 (2.0%), in 2 of 20 seeds
   - ``return invoiceIds[8]`` (agent's line: ``return invoiceMap[8]``)
   - ``if (queueMap.size > 518) {`` (agent's line: ``if (queueMap.size > 492) {``)
   - ``if (invoiceMap.price > 601) {`` (agent's line: ``if (invoiceMap.price > 569) {``)
23. **S12** agent → human, match `-`, tag `moved-2`: **2** lines of 60 (3.3%), in 1 of 20 seeds
   - ``for widget in route:``
   - ``return recordList[8]``
24. **S15** human → modified, match `fuzzy`, tag `renamed-rewritten`: **2** lines of 60 (3.3%), in 2 of 20 seeds
   - ``if profileList.count is None:`` (agent's line: ``if profile.count is None:``)
   - ``for (const record of profileList.limit) {`` (agent's line: ``for (const record of profileList.count) {``)
25. **S29** human → modified, match `fuzzy`, tag `edit-k2-lowsim`: **2** lines of 45 (4.4%), in 2 of 20 seeds
   - ``if cart.index is None:`` (agent's line: ``if cacheIds.index is None:``)
   - ``if session.limit is None:`` (agent's line: ``if sessionList.limit is None:``)
26. **S24** human → modified, match `fuzzy`, tag `amend-added`: **1** lines of 80 (1.3%), in 1 of 20 seeds
   - ``for recordIds in widgetCount:`` (agent's line: ``for recordIds in widgetMap:``)
27. **S24** human → modified, match `fuzzy`, tag `amend-rewritten`: **1** lines of 90 (1.1%), in 1 of 20 seeds
   - ``return entryIds[8]`` (agent's line: ``return entryMap[8]``)
28. **S27** agent → modified, match `fuzzy`, tag `squash-early-date`: **1** lines of 1781 (0.06%), in 1 of 20 seeds
   - ``for (const metricCount of metricMap.hint) {`` (agent's line: ``for (const queueCount of metricMap.count) {``)
29. **S28** human → modified, match `fuzzy`, tag `deleted-then-similar`: **1** lines of 80 (1.3%), in 1 of 20 seeds
   - ``return session[0]`` (agent's line: ``return sessionIds[0]``)

The full ranked list is `errorGroups` in `bench/results.json`.

## Confusion tables (development split)

Rows are the truth, columns the predicted kind, counts are lines (trivial truth lines are excluded).

Hard cases pooled (S11 and up), development split:

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 16974 | 9 | 1180 | 0 | 0 |
| modified | 0 | 1070 | 471 | 0 | 0 |
| human | 148 | 109 | 13762 | 0 | 0 |

<details><summary>S1 New file</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1264 | 0 | 0 | 0 | 0 |

</details>

<details><summary>S2 Edit inside human code</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 296 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 1290 | 0 | 0 |

</details>

<details><summary>S3 Whole-file rewrite</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 500 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 1166 | 0 | 0 |

</details>

<details><summary>S4 Old transcript format</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 490 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 1141 | 0 | 0 |

</details>

<details><summary>S5 Human edits after the agent</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 881 | 0 | 0 | 0 | 0 |
| modified | 0 | 325 | 115 | 0 | 0 |
| human | 0 | 3 | 145 | 0 | 0 |

</details>

<details><summary>S6 Formatter run</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1337 | 0 | 0 | 0 | 0 |

</details>

<details><summary>S7 Squashed history</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 2256 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 423 | 0 | 0 |

</details>

<details><summary>S8 Moved code</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1454 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 157 | 0 | 0 |

</details>

<details><summary>S9 Look-alike lines</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1612 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 1529 | 0 | 0 |

</details>

<details><summary>S10 Shell-created file</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1317 | 0 | 0 | 0 | 0 |

</details>

<details><summary>S11 Block moved into an existing file</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1423 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 667 | 0 | 0 |

</details>

<details><summary>S12 Small move, 1 or 2 lines</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1181 | 0 | 28 | 0 | 0 |
| human | 0 | 0 | 675 | 0 | 0 |

</details>

<details><summary>S13 Move of exactly two non-trivial lines</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1068 | 0 | 4 | 0 | 0 |
| human | 0 | 0 | 685 | 0 | 0 |

</details>

<details><summary>S14 Moved, re-indented and one identifier renamed</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1274 | 0 | 10 | 0 | 0 |
| modified | 0 | 0 | 38 | 0 | 0 |
| human | 0 | 0 | 40 | 0 | 0 |

</details>

<details><summary>S15 File renamed with git mv, then lightly edited</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 963 | 0 | 0 | 0 | 0 |
| modified | 0 | 123 | 59 | 0 | 0 |
| human | 0 | 2 | 118 | 0 | 0 |

</details>

<details><summary>S16 Agent splits human code into a new file</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 149 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 1141 | 0 | 0 |

</details>

<details><summary>S17 Formatter wraps long lines</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 598 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 752 | 0 | 0 |

</details>

<details><summary>S18 Formatter joins lines</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 333 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 461 | 0 | 0 |

</details>

<details><summary>S19 Imports sorted</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 291 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 485 | 0 | 0 |

</details>

<details><summary>S20 One-line objects expanded</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 723 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 852 | 0 | 0 |

</details>

<details><summary>S21 Rebase with much later committer dates</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1089 | 0 | 0 | 0 | 0 |
| modified | 0 | 62 | 19 | 0 | 0 |
| human | 0 | 0 | 320 | 0 | 0 |

</details>

<details><summary>S22 Rebase puts a pre-session human commit on top</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 676 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 1396 | 0 | 0 |

</details>

<details><summary>S23 Interactive rebase reorders commits</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1325 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 1057 | 0 | 0 |

</details>

<details><summary>S24 Commit amended by a person</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 603 | 0 | 0 | 0 | 0 |
| modified | 0 | 189 | 47 | 0 | 0 |
| human | 0 | 2 | 168 | 0 | 0 |

</details>

<details><summary>S25 Squash merge of a mixed branch</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 672 | 0 | 0 | 0 | 0 |
| modified | 0 | 106 | 37 | 0 | 0 |
| human | 0 | 0 | 480 | 0 | 0 |

</details>

<details><summary>S26 Squash merge that includes pre-session human work</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 614 | 0 | 0 | 0 | 0 |
| human | 100 | 87 | 1003 | 0 | 0 |

</details>

<details><summary>S27 Squash dated before some agent edits</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 646 | 1 | 1134 | 0 | 0 |

</details>

<details><summary>S28 Realistic human edits of agent lines</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 1091 | 8 | 4 | 0 | 0 |
| modified | 0 | 351 | 0 | 0 | 0 |
| human | 0 | 1 | 79 | 0 | 0 |

</details>

<details><summary>S29 Human edits of rising intensity</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 590 | 0 | 0 | 0 | 0 |
| modified | 0 | 239 | 271 | 0 | 0 |
| human | 0 | 6 | 362 | 0 | 0 |

</details>

<details><summary>S30 Person rewrites most of an agent file</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 363 | 0 | 0 | 0 | 0 |
| human | 0 | 11 | 711 | 0 | 0 |

</details>

<details><summary>S31 Agent lightly changes a person's lines</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 285 | 0 | 0 | 0 | 0 |
| human | 0 | 0 | 1054 | 0 | 0 |

</details>

<details><summary>S32 Agent reverts to the person's text</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 80 | 0 | 0 | 0 | 0 |
| human | 48 | 0 | 1256 | 0 | 0 |

</details>

<details><summary>S33 Agent overwritten by a later agent session</summary>

| truth \ predicted | agent | modified | human | unknown | trivial |
|---|---:|---:|---:|---:|---:|
| agent | 937 | 0 | 0 | 0 | 0 |

</details>

## Before and after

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
| S11 Block moved into an existing file | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S12 Small move, 1 or 2 lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 93.6% (92.6%–94.8%) → 97.7% (97.0%–98.3%) | 95.9% (95.3%–96.6%) → 98.5% (98.1%–98.9%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S13 Move of exactly two non-trivial lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 91.2% (89.4%–93.1%) → 99.6% (99.0%–100.0%) | 94.7% (93.6%–95.7%) → 99.8% (99.4%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S14 Moved, re-indented and one identifier renamed | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 94.7% (93.5%–95.7%) → 96.4% (95.6%–97.0%) | 94.9% (93.7%–95.8%) → 96.5% (95.7%–97.1%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S15 File renamed with git mv, then lightly edited | 100.0% (100.0%–100.0%) → 99.8% (99.6%–100.0%) | 72.0% (69.1%–74.2%) → 94.8% (93.4%–96.1%) | 74.6% (72.1%–76.6%) → 95.2% (93.8%–96.4%) | 0.0% (0.0%–0.0%) → 1.7% (0.0%–4.0%) |
| S16 Agent splits human code into a new file | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S17 Formatter wraps long lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 44.0% (35.5%–54.4%) → 100.0% (100.0%–100.0%) | 70.7% (68.8%–72.9%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S18 Formatter joins lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 64.9% (63.6%–66.3%) → 100.0% (100.0%–100.0%) | 84.9% (84.5%–85.2%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S19 Imports sorted | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S20 One-line objects expanded | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 27.0% (25.2%–28.8%) → 100.0% (100.0%–100.0%) | 66.5% (65.3%–67.7%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S21 Rebase with much later committer dates | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 98.4% (97.8%–99.0%) → 98.4% (97.8%–99.0%) | 98.7% (98.3%–99.2%) → 98.7% (98.3%–99.2%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S22 Rebase puts a pre-session human commit on top | 79.7% (78.8%–80.7%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 91.7% (91.2%–92.2%) → 100.0% (100.0%–100.0%) | 12.3% (11.5%–13.2%) → 0.0% (0.0%–0.0%) |
| S23 Interactive rebase reorders commits | 94.8% (94.1%–95.6%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 97.0% (96.5%–97.4%) → 100.0% (100.0%–100.0%) | 6.8% (5.9%–7.7%) → 0.0% (0.0%–0.0%) |
| S24 Commit amended by a person | 99.8% (99.4%–100.0%) → 99.8% (99.4%–100.0%) | 94.4% (93.2%–95.6%) → 94.4% (93.2%–95.6%) | 95.1% (94.1%–96.2%) → 95.1% (94.1%–96.2%) | 1.2% (0.0%–2.9%) → 1.2% (0.0%–2.9%) |
| S25 Squash merge of a mixed branch | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 95.5% (94.1%–96.8%) → 95.5% (94.1%–96.8%) | 97.1% (96.2%–98.0%) → 97.1% (96.2%–98.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S26 Squash merge that includes pre-session human work | 76.6% (75.9%–77.4%) → 76.6% (75.9%–77.4%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 89.6% (89.3%–90.0%) → 89.6% (89.3%–90.0%) | 15.7% (15.0%–16.4%) → 15.7% (15.0%–16.4%) |
| S27 Squash dated before some agent edits | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 36.3% (34.0%–38.6%) → 36.3% (34.0%–38.6%) | 36.3% (34.0%–38.5%) → 36.3% (34.0%–38.5%) | n/a → n/a |
| S28 Realistic human edits of agent lines | 99.9% (99.8%–100.0%) → 99.9% (99.8%–100.0%) | 95.4% (94.5%–96.2%) → 99.7% (99.5%–99.9%) | 84.3% (83.5%–85.0%) → 99.2% (98.4%–99.7%) | 1.3% (0.0%–3.8%) → 1.3% (0.0%–3.8%) |
| S29 Human edits of rising intensity | 99.3% (98.8%–99.8%) → 99.3% (98.8%–99.8%) | 75.4% (73.2%–77.4%) → 75.4% (73.2%–77.4%) | 81.1% (79.1%–83.0%) → 81.1% (79.1%–83.0%) | 1.6% (0.56%–2.8%) → 1.6% (0.56%–2.8%) |
| S30 Person rewrites most of an agent file | 97.1% (95.6%–98.6%) → 97.1% (95.6%–98.6%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 99.0% (98.5%–99.5%) → 99.0% (98.5%–99.5%) | 1.5% (0.69%–2.3%) → 1.5% (0.69%–2.3%) |
| S31 Agent lightly changes a person's lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S32 Agent reverts to the person's text | 62.5% (52.6%–76.9%) → 62.5% (52.6%–76.9%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 96.5% (94.7%–98.3%) → 96.5% (94.7%–98.3%) | 3.7% (1.8%–5.7%) → 3.7% (1.8%–5.7%) |
| S33 Agent overwritten by a later agent session | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | n/a → n/a |
| **Overall S1–S10** | 100.0% (99.9%–100.0%) → 100.0% (99.9%–100.0%) | 99.0% (98.8%–99.2%) → 99.0% (98.8%–99.2%) | 99.3% (99.2%–99.5%) → 99.3% (99.2%–99.5%) | 0.05% (0.0%–0.14%) → 0.05% (0.0%–0.14%) |
| **Overall hard cases** | 97.1% (96.9%–97.3%) → 98.6% (98.5%–98.7%) | 84.2% (83.6%–84.8%) → 91.6% (91.3%–91.9%) | 88.6% (88.3%–88.9%) → 94.3% (94.1%–94.5%) | 3.6% (3.3%–3.8%) → 1.8% (1.6%–2.0%) |
| **Overall, all** | 98.3% (98.2%–98.4%) → 99.1% (99.0%–99.2%) | 89.8% (89.3%–90.2%) → 94.4% (94.2%–94.6%) | 92.3% (92.1%–92.5%) → 96.0% (95.9%–96.2%) | 2.5% (2.4%–2.7%) → 1.3% (1.2%–1.5%) |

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
| S11 Block moved into an existing file | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S12 Small move, 1 or 2 lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 93.6% (92.6%–94.7%) → 97.5% (96.9%–98.2%) | 96.0% (95.4%–96.6%) → 98.4% (98.0%–98.8%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S13 Move of exactly two non-trivial lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 92.3% (90.6%–94.3%) → 99.6% (99.1%–100.0%) | 95.4% (94.3%–96.5%) → 99.8% (99.4%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S14 Moved, re-indented and one identifier renamed | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 94.2% (92.7%–95.5%) → 96.4% (95.8%–97.0%) | 94.3% (92.9%–95.6%) → 96.5% (95.9%–97.1%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S15 File renamed with git mv, then lightly edited | 100.0% (100.0%–100.0%) → 99.8% (99.4%–100.0%) | 70.4% (68.6%–72.2%) → 95.8% (94.8%–96.8%) | 73.1% (71.5%–74.8%) → 95.9% (94.7%–97.0%) | 0.0% (0.0%–0.0%) → 2.5% (0.0%–6.3%) |
| S16 Agent splits human code into a new file | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S17 Formatter wraps long lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 38.6% (31.3%–47.6%) → 100.0% (100.0%–100.0%) | 69.2% (67.5%–71.2%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S18 Formatter joins lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 64.7% (62.6%–67.2%) → 100.0% (100.0%–100.0%) | 84.6% (84.3%–85.0%) → 99.9% (99.6%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S19 Imports sorted | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S20 One-line objects expanded | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 27.1% (25.5%–28.7%) → 100.0% (100.0%–100.0%) | 66.9% (65.8%–67.9%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S21 Rebase with much later committer dates | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 98.7% (98.0%–99.3%) → 98.7% (98.0%–99.3%) | 98.9% (98.4%–99.5%) → 98.9% (98.4%–99.5%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S22 Rebase puts a pre-session human commit on top | 79.7% (78.7%–80.7%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 91.8% (91.3%–92.3%) → 100.0% (100.0%–100.0%) | 12.1% (11.2%–12.9%) → 0.0% (0.0%–0.0%) |
| S23 Interactive rebase reorders commits | 94.1% (93.7%–94.5%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 96.5% (96.2%–96.8%) → 100.0% (100.0%–100.0%) | 7.8% (7.0%–8.6%) → 0.0% (0.0%–0.0%) |
| S24 Commit amended by a person | 99.9% (99.7%–100.0%) → 99.9% (99.7%–100.0%) | 90.7% (89.5%–91.9%) → 90.7% (89.5%–91.9%) | 92.1% (91.1%–93.0%) → 92.1% (91.1%–93.0%) | 0.56% (0.0%–1.7%) → 0.56% (0.0%–1.7%) |
| S25 Squash merge of a mixed branch | 99.9% (99.6%–100.0%) → 99.9% (99.6%–100.0%) | 94.7% (93.8%–95.8%) → 94.7% (93.8%–95.8%) | 96.8% (96.0%–97.5%) → 96.8% (96.0%–97.5%) | 0.20% (0.0%–0.62%) → 0.20% (0.0%–0.62%) |
| S26 Squash merge that includes pre-session human work | 76.2% (75.1%–77.4%) → 76.2% (75.1%–77.4%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 89.4% (88.7%–90.2%) → 89.4% (88.7%–90.2%) | 16.0% (14.6%–17.3%) → 16.0% (14.6%–17.3%) |
| S27 Squash dated before some agent edits | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 36.7% (34.7%–38.6%) → 36.7% (34.7%–38.6%) | 36.6% (34.6%–38.5%) → 36.6% (34.6%–38.5%) | n/a → n/a |
| S28 Realistic human edits of agent lines | 99.9% (99.8%–100.0%) → 99.9% (99.8%–100.0%) | 95.9% (95.1%–96.7%) → 100.0% (100.0%–100.0%) | 85.0% (84.3%–85.7%) → 99.9% (99.8%–100.0%) | 1.3% (0.0%–3.8%) → 1.3% (0.0%–3.8%) |
| S29 Human edits of rising intensity | 99.5% (99.0%–99.9%) → 99.5% (99.0%–99.9%) | 76.1% (74.3%–78.0%) → 76.1% (74.3%–78.0%) | 81.7% (80.3%–83.1%) → 81.7% (80.3%–83.1%) | 1.2% (0.30%–2.2%) → 1.2% (0.30%–2.2%) |
| S30 Person rewrites most of an agent file | 97.1% (95.5%–98.6%) → 97.1% (95.5%–98.6%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 99.0% (98.4%–99.5%) → 99.0% (98.4%–99.5%) | 1.5% (0.70%–2.4%) → 1.5% (0.70%–2.4%) |
| S31 Agent lightly changes a person's lines | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) → 0.0% (0.0%–0.0%) |
| S32 Agent reverts to the person's text | 62.5% (52.6%–76.9%) → 62.5% (52.6%–76.9%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 96.5% (94.5%–98.4%) → 96.5% (94.5%–98.4%) | 3.8% (1.7%–5.9%) → 3.8% (1.7%–5.9%) |
| S33 Agent overwritten by a later agent session | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | n/a → n/a |
| **Overall S1–S10** | 100.0% (100.0%–100.0%) → 100.0% (100.0%–100.0%) | 99.0% (98.9%–99.2%) → 99.0% (98.9%–99.2%) | 99.3% (99.2%–99.5%) → 99.3% (99.2%–99.5%) | 0.02% (0.0%–0.05%) → 0.02% (0.0%–0.05%) |
| **Overall hard cases** | 97.0% (96.9%–97.2%) → 98.6% (98.4%–98.8%) | 83.7% (83.1%–84.2%) → 91.5% (91.2%–91.8%) | 88.3% (88.0%–88.6%) → 94.2% (94.0%–94.4%) | 3.6% (3.4%–3.9%) → 1.8% (1.6%–2.1%) |
| **Overall, all** | 98.2% (98.1%–98.3%) → 99.1% (99.1%–99.2%) | 89.4% (89.0%–89.8%) → 94.3% (94.1%–94.5%) | 92.1% (91.9%–92.3%) → 96.0% (95.8%–96.1%) | 2.6% (2.4%–2.7%) → 1.3% (1.1%–1.5%) |

Before = `bench/results.before.json`, saved with `node bench/run.js --save-before --src DIR` on a copy of the code before the change. After = the current results above. Scenarios missing from the before file show `n/a`.

## The attempted token rule (rejected)

Trigram Dice misses short lines with one changed identifier. That is the S5 recall
gap. A token-level rule was tried as a second route to a fuzzy match: lines are split into
tokens at identifier, number, string and operator boundaries, and token similarity is
`1 − (token edit distance / longer token count)`. The rule also required at least 4
tokens per line, and for lines under 8 tokens a single substituted token. The same-file
and time rules were unchanged. It is recorded in `bench/results.rejected-token-rule.json`
(S1–S10 only; it predates the hard cases).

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
| Development, floor 0.85 | **Overall S1–S10** | 100.0% (99.9%–100.0%) → 100.0% (99.9%–100.0%) | 99.0% (98.8%–99.2%) → 99.4% (99.3%–99.6%) | 99.3% (99.2%–99.5%) → 99.6% (99.5%–99.7%) | 0.05% (0.0%–0.14%) → 0.10% (0.02%–0.21%) |
| Held-out, floor 0.85 | S5 Human edits after the agent | 99.9% (99.7%–100.0%) → 99.7% (99.4%–99.9%) | 90.8% (89.5%–92.1%) → 94.5% (93.3%–95.6%) | 91.6% (90.5%–92.8%) → 94.7% (93.6%–95.8%) | 0.70% (0.0%–2.2%) → 2.8% (0.71%–5.1%) |
| Held-out, floor 0.85 | **Overall S1–S10** | 100.0% (100.0%–100.0%) → 100.0% (99.9%–100.0%) | 99.0% (98.9%–99.2%) → 99.4% (99.3%–99.6%) | 99.3% (99.2%–99.5%) → 99.6% (99.5%–99.7%) | 0.02% (0.0%–0.05%) → 0.07% (0.02%–0.13%) |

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
| S11 Block moved into an existing file | 68.1% | 0.0% | 31.9% |
| S12 Small move, 1 or 2 lines | 62.7% | 0.0% | 35.8% |
| S13 Move of exactly two non-trivial lines | 60.8% | 0.0% | 39.0% |
| S14 Moved, re-indented and one identifier renamed | 96.5% | 0.0% | 0.0% |
| S15 File renamed with git mv, then lightly edited | 95.2% | 1.7% | 0.0% |
| S16 Agent splits human code into a new file | 11.6% | 0.0% | 88.4% |
| S17 Formatter wraps long lines | 74.0% | 0.0% | 26.0% |
| S18 Formatter joins lines | 57.0% | 0.0% | 43.0% |
| S19 Imports sorted | 37.5% | 0.0% | 62.5% |
| S20 One-line objects expanded | 79.8% | 0.0% | 20.2% |
| S21 Rebase with much later committer dates | 98.7% | 0.0% | 0.0% |
| S22 Rebase puts a pre-session human commit on top | 57.8% | 0.0% | 42.2% |
| S23 Interactive rebase reorders commits | 62.3% | 0.0% | 37.7% |
| S24 Commit amended by a person | 95.1% | 1.2% | 0.0% |
| S25 Squash merge of a mixed branch | 97.1% | 0.0% | 0.0% |
| S26 Squash merge that includes pre-session human work | 89.6% | 15.8% | 0.0% |
| S27 Squash dated before some agent edits | 36.3% | n/a | 0.0% |
| S28 Realistic human edits of agent lines | 99.4% | 1.3% | 0.0% |
| S29 Human edits of rising intensity | 81.1% | 1.6% | 0.0% |
| S30 Person rewrites most of an agent file | 99.0% | 1.5% | 0.0% |
| S31 Agent lightly changes a person's lines | 21.3% | 0.0% | 78.7% |
| S32 Agent reverts to the person's text | 5.8% | 4.1% | 90.3% |
| S33 Agent overwritten by a later agent session | 100.0% | n/a | 0.0% |
| **Overall S1–S10** | 68.0% | 0.05% | 31.3% |
| **Overall hard cases** | 68.4% | 1.9% | 25.9% |
| **Overall, all** | 68.3% | 1.3% | 27.8% |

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
- **Hard cases are my construction.** The hard scenarios were written to probe known weak
  spots (moves, reformatting, rebased dates). Their share of the data says nothing about
  how often these cases occur in real repositories. Several truth rules are debatable and are
  flagged in the scenario text.
- **Small samples.** Each scenario has 20 seeds and 20 to 120 line files. The
  bootstrap intervals show seed-level variation; per-scenario intervals are wide.
- **The anchor is a design choice.** It makes pre-session human lines classifiable.
  Run `node bench/run.js --sensitivity` to see results without it (about twice the runtime).
- **One change was tried and rejected.** The token rule was designed after seeing S5
  fail on development seeds. The specified floor (0.75) failed the development gate. A
  floor of 0.85, chosen on development seeds, passed development and failed on the
  held-out split, which is the fair test. It was reverted.

## Reproduce

```sh
npm run bench                 # development split
node bench/run.js --heldout   # held-out split
node bench/run.js --only S17,S22 --seeds 5     # quick look while tuning; writes nothing
node bench/run.js --save-before --src DIR      # regenerate the before numbers from a copy of older code
```

Each full run rewrites its results file and this document. Runtime is about 84 s per split on the machine that produced it (3 worker threads).
