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
npm run bench                     # about 67 seconds
node bench/run.js --sensitivity   # the same, without the coverage anchor (about twice as long)
```

The run rewrites `bench/results.json` and `docs/BENCHMARK.md`. Commit both
when they change.

**Rule: a pull request that changes attribution must include a bench run.**
That covers `src/attribute.js`, `src/normalize.js`, `src/git.js`,
`src/sources/*`, `src/cache.js`, and any constant in them. Run `npm run bench`,
commit the updated `bench/results.json` and `docs/BENCHMARK.md`, and say in the
pull request description what changed and why. If a number gets worse, explain
the trade-off. Do not change a threshold to make one scenario pass without
reporting the others.

## Adding a transcript source

A source turns one agent's logs into events. `src/sources/claude.js` and
`src/sources/codex.js` are the models.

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
   environment variable).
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
