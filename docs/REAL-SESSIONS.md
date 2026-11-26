# Real-session accuracy evaluation

This evaluation checks agentblame against sessions produced by the real Claude Code CLI,
not against synthetic transcripts. The synthetic benchmark (`docs/BENCHMARK.md`) writes its transcripts
itself, so it cannot show how the tool behaves on what Claude Code actually writes. Here, ground truth comes from
the files on disk. The transcripts come from a real `claude -p` run.

Generated 2026-11-26T16:22:19.456Z by `node bench/real/run.js`. Results: `bench/real/results.json`.
Claude Code version 2.1.332 (Claude Code), model `haiku`, 10 tasks scored.

## Method

1. **Seed.** Each task copies its human-written fixture files (2 to 4 files, 30 to 120 lines) into a new
   temporary git repository. The commit is authored as `human` and dated 3 days before the run.
2. **Ground truth before the agent.** Every seed line is labelled `human`.
3. **Real agent session.** `claude -p` runs in that repository with `--model haiku`,
   `--permission-mode acceptEdits`, a tool allowlist (`Edit Write MultiEdit Read Glob Grep Bash(node:*) Bash(python3:*) Bash(cat:*) Bash(mkdir:*)`),
   `--max-turns 25` and a 6-minute timeout. The prompt says to
   work only in that directory and not to run git. The cost and duration come from the JSON result.
4. **Ground truth after the agent.** Each file is diffed line by line against its snapshot (LCS). Added or
   changed lines are `agent`. Lines that survive keep their label. New files are all `agent`. The
   result is committed as `agent session`.
5. **Scripted human phase.** A deterministic PRNG seeded from the task id makes these edits:
   - 20% of the agent's non-trivial lines get one renamed identifier or one changed number → `modified`.
   - 5% of them are fully rewritten (under half of the new line's trigrams come from the old line) → `human`.
   - 3 to 6 new human lines are inserted as one block in one file → `human`.
   - One file gets a reformat pass: re-indented to 4 spaces per level and single quotes swapped to double. Labels are unchanged.

   The result is committed as `human edits`, dated now.
6. **Attribution.** `loadContext(root, { codex: false, notes: false, cache: false })` reads the default
   `~/.claude/projects` directory. Then `attributeFile` runs on every file.
7. **Scoring.** Lines where `isTrivial` (from `src/normalize.js`) is true are excluded. Precision, recall,
   kind accuracy and human-as-AI use the same definitions as `bench/run.js`.
8. **Aggregation.** Totals pool the line counts of all tasks. The 95% intervals are percentile intervals from
   1000 bootstrap resamples over tasks (with replacement), PRNG seed 20260601.

## Results

| Task | Kind | Lang | Files | Scored lines | Precision | Recall | Kind acc. | Human as AI | Unknown | Cost / time |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| js-validate-config | edit | js | 3 (0 new) | 186 | 100.0% | 100.0% | 44.1% | 0.0% | 55.9% | $0.0188 / 34.8s |
| js-retry-helper | edit | js | 2 (0 new) | 87 | 100.0% | 94.1% | 28.7% | 0.0% | 71.3% | $0.0150 / 22.5s |
| py-verbose-flag | edit | py | 2 (0 new) | 96 | 100.0% | 100.0% | 19.8% | 0.0% | 80.2% | $0.0220 / 40.7s |
| js-paginate-fix | edit | js | 3 (0 new) | 108 | 100.0% | 88.9% | 14.8% | 0.0% | 85.2% | $0.0150 / 19.6s |
| js-rate-limit | create | js | 4 (2 new) | 226 | 100.0% | 100.0% | 71.7% | 0.0% | 28.3% | $0.0191 / 35.6s |
| js-storage-async | edit | js | 2 (0 new) | 114 | 100.0% | 90.1% | 65.8% | 0.0% | 34.2% | $0.0173 / 25.3s |
| py-csv-export | both | py | 3 (1 new) | 105 | 100.0% | 100.0% | 16.2% | 0.0% | 83.8% | $0.0191 / 32.2s |
| py-inventory-tests | create | py | 3 (1 new) | 293 | 100.0% | 100.0% | 69.6% | 0.0% | 30.4% | $0.0219 / 41.1s |
| js-feed-relative-dates | both | js | 3 (1 new) | 158 | 100.0% | 100.0% | 48.1% | 0.0% | 51.9% | $0.0176 / 39.5s |
| py-cache-lru | both | py | 3 (1 new) | 153 | 100.0% | 100.0% | 38.6% | 0.0% | 61.4% | $0.0163 / 34s |

**Overall** (10 tasks, 1526 scored lines):

| Metric | Value (95% CI over tasks) |
|---|---|
| Precision | 100.0% (100.0%–100.0%) |
| Recall | 98.6% (95.2%–100.0%) |
| Kind accuracy | 48.2% (32.7%–60.0%) |
| Human as AI | 0.0% (0.0%–0.0%) |
| Unknown (share of scored lines) | 51.8% |
| Kind accuracy over attributed lines only (diagnostic) | 100.0% |

Total agent cost **$0.1820**, total agent time 325.3 s
(from Claude Code's own JSON result).

### Tools the agent used

- `js-validate-config`: Glob 1, Read 2, Edit 5, Bash 2
- `js-retry-helper`: Read 1, Write 1, Bash 2
- `py-verbose-flag`: Glob 1, Read 2, Edit 4, Bash 6, Write 1
- `js-paginate-fix`: Read 2, Edit 2, Bash 2
- `js-rate-limit`: Glob 1, Bash 4, Read 1, Write 2, Edit 1
- `js-storage-async`: Bash 3, Read 2, Write 2
- `py-csv-export`: Glob 1, Read 2, Write 2, Edit 3, Bash 4
- `py-inventory-tests`: Bash 7, Write 1
- `js-feed-relative-dates`: Bash 4, Edit 4, Write 1
- `py-cache-lru`: Glob 1, Read 2, Write 1, Edit 4, Bash 1

## Reading the numbers

- **Unknown lines count as wrong in kind accuracy.** Seed lines are dated 3 days before the first transcript, so
  attribution labels untouched seed lines `unknown` (it has no transcript covering them). This is the tool's
  intended answer for code that predates the transcripts, and the ground truth says `human`. The diagnostic
  row shows accuracy with those lines removed. Precision, recall and human-as-AI are not affected, since
  `unknown` is never counted as AI.
- **Synthetic runs add an anchor.** `bench/run.js` adds an unrelated session 5 days earlier so that human
  code is covered. This evaluation adds none, because every transcript is real and the run costs money.

## Costs and what was kept

- Each task is one real `claude -p` session. The total cost is in the table and in `results.json`.
- **Transcripts stay in your Claude Code history.** Claude Code wrote each session to
  `~/.claude/projects/<encoded temp path>/<session>.jsonl`. This script reads those files but does not delete them,
  so they remain in the user's Claude Code history under `~/.claude`. The temporary repositories are
  deleted unless `--keep` is given.

## Caveats

- **One model.** Every session uses `haiku`. Results for other models are not implied.
- **Tasks are ours.** We wrote the ten tasks and their seed code. They are small (30 to 120 line files), and
  they do not represent a production codebase.
- **Scripted human edits.** Light edits rename one identifier or change one number. Full rewrites and the
  inserted block come from templates. Real human edits are usually larger and mixed with agent code.
- **n = 10 tasks.** Intervals over tasks are wide, and a single task moves the totals a lot.
- **Global Claude Code settings apply.** The sessions use the user's `~/.claude` configuration (global
  CLAUDE.md, hooks). The temporary repositories sit outside the home directory, so no project CLAUDE.md applies.
- **Writes the parser cannot see.** The tool reads Edit, Write, MultiEdit, Bash `cat` heredocs and `sed -i`.
  Files that a `node` or `python3` script writes are not visible to it, so their lines would show as `unknown`
  or `human` in the attribution while the truth says `agent`. Tool counts come from the top-level transcript
  and from `subagents/` where present.

## Reproduce

```sh
node bench/real/run.js            # all 10 tasks, real usage
node bench/real/run.js --tasks 1  # smoke test
node bench/real/run.js --keep     # keep the temporary repositories
```
