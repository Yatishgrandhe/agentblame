# Contributing

Thanks for looking at agentblame. Bug reports, transcript samples that the
parser misreads (with secrets removed), and pull requests are all welcome.

## Setup

- Node 20 or later, and git. The CLI has no npm dependencies, so there is
  nothing to install for the CLI.
- For the Rust crate and the site: Rust stable with the `wasm32-unknown-unknown`
  target, and `wasm-bindgen-cli` 0.2.130 (`cargo install --locked wasm-bindgen-cli --version 0.2.130`).
- For the site: `cd site && npm ci`.

## Tests

```sh
npm test                          # unit tests in test/
cd crates/codecity && cargo test --release
cd site && npm run lint && npm run build
```

Add a test for every behavior change. Tests should use fixtures and temporary
repositories and directories, never your real `~/.claude` or `~/.codex`.

## The benchmark

```sh
npm run bench                     # about 45 seconds
node bench/run.js --sensitivity   # the same, without the coverage anchor (about twice as long)
node bench/run.js --heldout       # held-out seeds, for reporting; writes bench/results.heldout.json
node bench/run.js --only S11,S12  # tuning: run just these scenarios; writes no files
node bench/run.js --seeds 5       # tuning: N seeds per scenario instead of 20
node bench/run.js --jobs 2        # worker threads (default 3, at most 4)
node bench/run.js --src DIR       # attribute with DIR/src instead of this checkout
node bench/run.js --docs          # rewrite docs/BENCHMARK.md from the saved results; no runs
node bench/run.js --save-before   # save both splits as bench/results.before.json
```

`--save-before` also takes `--also-current` when the code under test is the
current code too; then the run writes the results files and the docs as well.

The run rewrites `bench/results.json` and `docs/BENCHMARK.md`. Commit both
when they change.

Scenarios S1 to S10 are the original set. S11 to S33 are 23 hard cases in
`bench/hard.js`. They cover block moves, renames with `git mv`, formatter
wraps and joins, import sorting, rebases, squash merges, and people editing
agent lines.

### Speed

`bench/perf/run.js` times the CLI on a generated git history with many
sessions. It creates its own data and does not read `~/.claude`. `--work DIR`
holds the generated data and the caches.

| Preset | Commits | Sessions | Transcripts |
|---|---:|---:|---:|
| `small` | 600 | 60 | 6 MB |
| `medium` | 3000 | 400 | 60 MB |
| `large` | 10000 | 1500 | 400 MB |
| `huge` | 20000 | 1500 | 800 MB |

```sh
node bench/perf/run.js --preset small --work DIR --out small.json
node bench/perf/run.js --preset large --work DIR --src /path/to/base --label base --out base.json
node bench/perf/run.js --preset large --work DIR --src . --label new --out new.json --profile
node bench/perf/run.js --compare base.json new.json   # checks that each command prints the same output
```

`--seed N` changes the generated data. `--profile` repeats `stats` and `blame`
under `node --cpu-prof`.

**Rule: a pull request that changes attribution must include a bench run.**
That covers `src/attribute.js`, `src/normalize.js`, `src/git.js`,
`src/sources/*`, `src/cache.js`, and any constant in them. Run `npm run bench`,
commit the updated `bench/results.json` and `docs/BENCHMARK.md`, and say in the
pull request description what changed and why. If a number gets worse, explain
the trade-off. Do not change a threshold to make one scenario pass without
reporting the others.

## Adding a transcript source

A source turns one agent's logs into events. The current sources are Claude Code
(`src/sources/claude.js`), Codex (`src/sources/codex.js`) and OpenCode
(`src/sources/opencode.js`). Shell command parsing is shared in
`src/sources/shell.js`. `claude.js` and `codex.js` are the models for a source
that reads files. `opencode.js` reads a SQLite database and does not use the
transcript cache.

1. Add `src/sources/<name>.js` that exports a loader. It walks the source's
   directory (see `walkJsonl` in `src/sources/walk.js`), and for each file calls
   `cachedTranscript(file, parse, { cache, namespace: '<name>\0' })`.
2. The parser returns events with `source`, `sessionId`, `ts` (epoch ms),
   `model`, `prompt`, `tool`, `file` (absolute path), `verified`, and
   `added: [{ text, block, pos }]`. Set `verified: false` unless a tool result
   confirms what landed on disk. `block` groups lines from the same hunk, and
   `pos` is the line's position in the file.
3. Wire the loader into `loadContext` in `src/attribute.js`, with an option to
   disable it (`--no-<name>`) and a directory override (`--<name>-dir`, and an
   environment variable). OpenCode is the exception: it takes a file
   (`--opencode-db FILE`, and `OPENCODE_DB`).
4. Add fixture transcripts and tests in `test/`. Cover: a normal write, an error
   result, a prompt followed by several writes, and a file outside the repository.
5. If the parser's output changes for existing transcripts, bump `CACHE_VERSION`
   in `src/cache.js`.
6. Run the benchmark (see above). The benchmark generator writes only Claude
   Code format transcripts today, so a new source does not change its numbers
   unless you extend `bench/`.
7. Document the source in the README (Limits, Privacy) and in
   `docs/DESIGN.md`, section 3.

## Style

- Plain ES modules, no dependencies. Keep it that way unless there is a strong
  reason; the zero-dependency install is a feature.
- Comments explain why, not what.
- Keep changes focused. Separate refactors from behavior changes.

## Privacy

Never commit transcripts or prompts from real sessions, even as test fixtures.
Write synthetic fixtures. If you need a real transcript to reproduce a bug,
redact it first and check that no paths, names, emails or keys remain.
