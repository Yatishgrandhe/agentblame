# agentblame

[![npm version](https://img.shields.io/npm/v/agentblame.svg)](https://www.npmjs.com/package/agentblame)
[![CI](https://github.com/Yatishgrandhe/agentblame/actions/workflows/ci.yml/badge.svg)](https://github.com/Yatishgrandhe/agentblame/actions/workflows/ci.yml)

agentblame: git blame for AI-written code.

Find the prompt behind any line of code.

agentblame reads the session logs Claude Code, Codex and OpenCode already keep on your machine, lines them up with git history, and shows which lines an agent wrote, which ones you rewrote, and the exact prompt behind each.

Runs locally. No account, no upload, no telemetry.

## Quick start

```sh
npx agentblame src/app.ts
```

Blame a line range from this repository:

```
$ NO_COLOR=1 node bin/agentblame.js src/normalize.js:1-12
 1 AI opus-5-5        (prompt)                                 │ import { createHash } from 'node:crypto';
 2                                                             │ 
 3                                                             │ /**
 4 AI opus-5-5        (prompt)                                 │  * Normalization is what lets attribution survive formatters (prettier, black,
 5 AI opus-5-5        〃                                        │  * gofmt): indentation, whitespace runs, quote style, trailing commas and
 6 AI opus-5-5        〃                                        │  * semicolons are ignored. Two lines that differ only in those ways are the
 7 AI opus-5-5        〃                                        │  * "same" line for attribution purposes.
 8                                                             │  */
 9 AI opus-5-5        (prompt)                                 │ export function normalizeLine(line) {
10 AI opus-5-5        〃                                        │   return line
11 AI opus-5-5        〃                                        │     .replace(/\r$/, '')
12 AI opus-5-5        〃                                        │     .trim()
```

Each row gives the line's origin: `AI` for agent-written, `AI~` for agent-written and then edited by a person, `human`, or `?` for lines older than your transcripts. The note column shows the prompt that produced the line; it is replaced with `(prompt)` here. Run `agentblame why <file>:<line>` for the full prompt, model and session, and a resume command for Claude Code, Codex and OpenCode sessions. For an edit made by a subagent, it also shows the task the subagent was given.

## Commands

| Command | What it does |
|---|---|
| `agentblame <file>[:<line>[-<end>]]` | Blame a file: the origin of each line, per line. |
| `agentblame why <file>:<line>` | The prompt, model, session and transcript behind one line. |
| `agentblame stats [paths…]` | Share of attributable lines written by agents, the prompts that produced the most surviving code, and the most agent-written files. |
| `agentblame map [-o file.html]` | Writes a self-contained HTML provenance map, with redacted prompts unless `--no-prompts` is given. |
| `agentblame notes [<rev-range>]` | Stores attribution in git notes under `refs/notes/agentblame`. |

## Options

| Flag | Meaning |
|---|---|
| `--json` | Machine-readable output. |
| `--prompts` | `notes` only: store redacted prompt text. Off by default. |
| `--no-prompts` | Omit prompt text from `map`, `pr` and JSON output. |
| `--no-claude` | Ignore Claude Code transcripts (`~/.claude/projects`). |
| `--no-codex` | Ignore Codex transcripts (`$CODEX_HOME/sessions`, default `~/.codex/sessions`). |
| `--no-opencode` | Ignore the OpenCode log (`~/.local/share/opencode/opencode.db`). |
| `--no-notes` | Ignore `refs/notes/agentblame`. |
| `--claude-dir DIR` | Claude Code transcripts location (default `~/.claude/projects`). |
| `--deep` | Scan every Claude project directory, not only those that can touch this repository (slow). |
| `--no-cache` | Do not read or write the parsed-transcript cache (`~/.cache/agentblame`). |
| `--codex-dir DIR` | Codex sessions location (default `~/.codex/sessions`, or `$CODEX_HOME/sessions` when `CODEX_HOME` is set). |
| `--opencode-db FILE` | OpenCode log location (default `~/.local/share/opencode/opencode.db`). |
| `--top N` | Rows in `stats` tables (default 5). |
| `-o, --out FILE` | Output path for `map`. |
| `-h, --help` | Show help. |

Environment variables `AGENTBLAME_CLAUDE_DIR` and `AGENTBLAME_CODEX_DIR` set the transcript locations when the flags are not given. `CODEX_HOME` moves the Codex home. `OPENCODE_DB` (an absolute path) sets the OpenCode log, and `XDG_DATA_HOME` moves its default directory. `XDG_CACHE_HOME` moves the cache. `NO_COLOR` disables colored output.

## How it works

agentblame works in four steps. The details and constants are in [docs/DESIGN.md](docs/DESIGN.md).

1. **Read what the agent wrote.** Claude Code records the result of each edit. agentblame uses the lines that landed on disk (`structuredPatch`, or the diff for a Bash edit) and drops edits that failed or were rejected. Files created with a shell heredoc are found from the command text and marked unverified. Codex and OpenCode sessions are read from their own logs. Codex `apply_patch` and OpenCode support are experimental.
2. **Match lines, ignoring formatting.** Indentation, whitespace runs, quote style, trailing commas and semicolons are normalized before lines are compared, so running a formatter afterwards does not change who wrote a line. Trivial lines (braces, blank lines, `return;`) are never attributed.
3. **Check the order of events with git.** An agent edit can only explain a line if it happened no later than the commit that introduced the line, allowing five minutes of clock skew. Blame runs with `-w -M -C`, so reformatted and moved code keeps its origin. A block of at least three consecutive lines from one agent edit is credited when it moved to another file. Files renamed with `git mv` keep their history. A moved or fuzzy match must also be no later than the line's author date, so a rebase cannot give an older human line to a later agent edit.
4. **Say how sure it is.** Each line gets a kind and a confidence. `agent` and `modified` come with `exact` or `normalized` matches (high confidence), or `moved` matches (medium). A `reflowed` match (medium) means a formatter wrapped or joined a statement and its text matches an agent line. `modified` lines that differ from the agent's version by fuzzy similarity are reported with a similarity score. Lines older than the earliest transcript are `unknown`, never `human`.

## Accuracy

### Real Claude Code sessions

These numbers were measured with v0.1.1 and have not been rerun since. The main result comes from ten tasks run through the real Claude Code CLI (`claude -p --model haiku`). Ground truth comes from the files on disk, and the run scores 1,526 lines. The method, per-task results and caveats are in [docs/REAL-SESSIONS.md](docs/REAL-SESSIONS.md).

| Metric | Value (95% CI over tasks) |
|---|---|
| Precision | 100.0% (100.0%–100.0%) |
| Recall | 98.6% (95.2%–100.0%) |
| Kind accuracy | 48.2% (32.7%–60.0%) |
| Human as AI | 0.0% (0.0%–0.0%) |

51.8% of the scored lines were `unknown`, because the seed code predates the transcripts. agentblame labels those lines `unknown` rather than guessing, and the ground truth calls them `human`. That puts kind accuracy at 48.2%. Over the lines agentblame did attribute, kind accuracy is 100%. Precision and recall are not affected, because `unknown` is never counted as AI.

The human-as-AI result is lightly tested. Only 84 lines were scripted human edits after the agent (34 fully rewritten, 50 inserted). A further 134 lines were lightly edited, and those still count as agent-written.

### Synthetic benchmark

The synthetic benchmark uses generated repositories with known authorship, and its transcripts are written by the harness. It tests the matching rules under controlled conditions. It does not measure real sessions. The table is the held-out split (seeds not used for tuning) from `bench/results.heldout.json`, with 95% bootstrap confidence intervals over 20 seeds per scenario. The development split gives similar numbers and is in [docs/BENCHMARK.md](docs/BENCHMARK.md).

| Held-out split | Lines | Precision | Recall | Kind accuracy | Human as AI |
|---|---:|---:|---:|---:|---:|
| Everyday cases (S1 to S10) | 17854 | 100.0% (100.0%–100.0%) | 99.0% (98.9%–99.2%) | 99.3% (99.2%–99.5%) | 0.02% (0.0%–0.05%) |
| Hard cases (S11 to S33) | 34102 | 98.6% (98.4%–98.8%) | 91.5% (91.2%–91.8%) | 94.2% (94.0%–94.4%) | 1.8% (1.6%–2.1%) |
| **All 33** | 51956 | 99.1% (99.1%–99.2%) | 94.3% (94.1%–94.5%) | 96.0% (95.8%–96.1%) | 1.3% (1.1%–1.5%) |

The hard cases are file moves and renames, formatters that wrap or join lines, rebases, amended commits, squash merges and agent code that a person then edits. The largest remaining errors are:

- **Back-dated squash merges (S27).** Recall is 36.7%. When the squash commit is dated before the agent's edit, git's dates contradict the transcript and the line is reported as `human`.
- **Edited agent lines (S5, S29).** When a person changes several words of an agent line, or one word of a short line, it is often reported as `human`.
- **Squash merges that contain older human work (S26).** 16% of the person's lines are reported as AI, because the squash gives them a date after the agent's edit and they look like agent lines.

Precision is the share of lines predicted as agent-written that really were. Recall is the share of agent-written lines that were predicted as agent-written. Kind accuracy counts a prediction of `unknown` or `trivial` as wrong. Human as AI is the share of person-written lines predicted as agent-written.

The synthetic kind accuracy uses a coverage anchor that real repositories lack. Each benchmark repository gets an unrelated agent session five days earlier, so transcript coverage starts before the human-written files. Without that anchor, synthetic kind accuracy on the development split is 68.3% instead of 96.0%. `node bench/run.js --sensitivity` shows those results.

Caveats for the synthetic results:

- **Synthetic code.** Code lines come from templates and word lists. Real code repeats idioms more often, so false and missed matches may differ.
- **Simulated human edits.** Light edits change one token. Full rewrites replace lines with random ones. Real edits are usually larger and more mixed.
- **One model name and one edit style.** Every simulated edit uses the same model name and a single tool call per change. No subagents, no MultiEdit.
- **Small samples.** Each scenario has 20 seeds and 40 to 120 line files, so per-scenario intervals are wide.

Full method and scenario descriptions: [docs/BENCHMARK.md](docs/BENCHMARK.md). Real-session method and caveats: [docs/REAL-SESSIONS.md](docs/REAL-SESSIONS.md).

## Limits

- Code pasted from a chat window is not tracked. There is no agent session on disk behind it.
- Transcripts must be on this machine. Sessions from other machines are visible only if a teammate shared them through git notes.
- A line that a person retypes exactly as the agent wrote it still counts as the agent's.
- Files written by programs an agent ran (a build step, a code generator, a migration tool) count as human, because no agent edit put those lines on disk.
- Codex support is experimental. Its fixtures include logs written by codex-cli 0.180.0 (see `test/fixtures/codex/README.md`) and the openai/codex source at tag `rust-v0.180.0`. Codex patches count when the harness records that they landed; agentblame does not check the disk for them. `*** Move to` renames are followed to the new path.
- OpenCode support is experimental.
- Shell writes that agentblame cannot follow are not counted: writes inside an `if` or a loop, writes after `||`, and writes to a path built from a variable it has not seen assigned.
- A squash merge given an older date than the agent's edit loses that edit's credit.
- Attribution depends on the transcript format. A Claude Code change in the format of its logs can reduce coverage until agentblame is updated.

## Privacy

- Everything runs locally. agentblame makes no network calls and has no telemetry.
- It reads `~/.claude/projects`, `~/.codex/sessions` (or `$CODEX_HOME/sessions`, and its `archived_sessions` sibling), and the OpenCode database (`~/.local/share/opencode/opencode.db`, unless `OPENCODE_DB`, `XDG_DATA_HOME` or `--opencode-db` says otherwise). It also reads your git repository. The OpenCode database is opened read-only, by `node:sqlite` or by the `sqlite3` command. It writes a parse cache under `~/.cache/agentblame`.
- Prompts are redacted before they appear in a map, a PR report, a git note or JSON output. Redaction covers:
  - user names in home directory paths (`/Users/<name>`, `/home/<name>`, `C:\Users\<name>`);
  - private key blocks;
  - API keys: `sk-`, `sk-ant-`, and Stripe-style `sk_live_`, `pk_test_` and similar keys;
  - npm, GitHub, GitLab and Slack tokens, AWS access key IDs and Google API keys;
  - JWTs and `Bearer` or `Basic` authorization values;
  - quoted and unquoted values of `password`, `secret`, `token`, `api_key`, `access_key` and `client_secret`;
  - email addresses;
  - long hex strings and long base64-looking blobs.
- Redaction is pattern-based and can miss secrets; use `--no-prompts` when in doubt.
- `--no-prompts` removes prompt text from `map`, `pr` and `--json` output entirely. `notes` stores no prompt text unless you pass `--prompts`.
- `blame` and `why` print prompt text to your terminal. Scrubbing is best effort, so review a map or note before you share it.

## Sharing provenance with your team (git notes)

`agentblame notes` writes a note for each commit that contains agent-written lines. The note records the source, session, model, time, file, and a hash of each line. It is stored under `refs/notes/agentblame`, not in your branches.

Prompts are not stored in notes unless you pass `--prompts`, because notes are pushed with the repo. With `--prompts`, the note also includes a redacted, truncated prompt.

```sh
agentblame notes                                    # annotate commits since transcript coverage began
git push origin refs/notes/agentblame               # share them
git fetch origin refs/notes/agentblame:refs/notes/agentblame   # teammates fetch them
```

Teammates then see the same answers from `blame`, `why`, `stats` and `map` without your transcripts. Notes are not signed. Treat them as a record of what the author claimed. Pushing them shares session IDs, models, times and line hashes with everyone who can read the remote, and it shares prompts too if you used `--prompts`.

## Pull requests and CI

`agentblame pr <base>[..<head>]` attributes the lines a pull request adds. The head defaults to `HEAD`.

```sh
agentblame pr origin/main                  # terminal summary: % agent, lines by kind, per file, top prompts
agentblame pr origin/main --json           # machine-readable
agentblame pr origin/main --markdown       # a GitHub PR comment body
agentblame pr origin/main --markdown --no-prompts
agentblame pr origin/main --fail-under-attributed 60   # exit 1 if under 60% of added lines have known provenance
```

In CI there are usually no transcripts, so the report relies on git notes. Teammates push them with `git push origin refs/notes/agentblame`, and the CI job fetches them. Lines that no note or transcript covers show as `unknown`, not `human`.

`--fail-under-attributed` checks provenance coverage, not quality. A team can use it to require that agent-heavy PRs carry notes. It cannot tell whether the code is good.

The composite action in [`action/`](action/README.md) runs the report on pull requests, writes it to the job summary, and posts or updates one PR comment. It needs `fetch-depth: 0`. Prompts stay out of the comment unless you set `prompts: true`.

## Development

Requirements: Node 20 or later and git. The CLI has no npm dependencies.

```sh
npm test                       # unit tests (node --test)
npm run bench                  # accuracy benchmark, about 45 seconds; rewrites bench/results.json and docs/BENCHMARK.md
cd crates/codecity && cargo test --release
crates/codecity/build.sh       # build the WebAssembly used by the site (needs the wasm32-unknown-unknown target and wasm-bindgen-cli 0.2.130)
cd site && npm ci && npm run dev
```

The site lives in `site/`. The generated WebAssembly files `site/src/wasm` and `site/public/wasm` are committed, so the site builds without a Rust toolchain.

Contributing guidelines are in [CONTRIBUTING.md](CONTRIBUTING.md). Design notes are in [docs/DESIGN.md](docs/DESIGN.md).

## About this project

This tool and its site were written by AI agents. Running `agentblame stats` on this repository shows how much of it agents wrote.

## License

MIT. See [LICENSE](LICENSE).
