# Design

This document describes how agentblame turns agent transcripts into per-line
provenance. It covers the data model, the attribution algorithm with its
constants, transcript discovery, the shell parser, the git notes format, the
threat model, known failure modes and future work. Source references are to
files in `src/`.

## 1. Data model

### Events

An **event** is one agent write: at time `ts`, in session `sessionId`, answering
prompt `prompt`, the agent added lines `added` to file `file`. Events come from
three places and share one shape:

| Field | Meaning |
|---|---|
| `source` | `claude`, `codex`, or `notes` (a git note read back in). |
| `sessionId` | Session identifier from the transcript. |
| `ts` | Epoch milliseconds of the assistant message that issued the tool call (or the note's timestamp). |
| `model` | Model name as recorded, or null. |
| `prompt` | The most recent user prompt before the write. |
| `promptTs` | Time of that prompt. |
| `transcript` | Path of the transcript file (absent for notes). |
| `tool` | `Edit`, `MultiEdit`, `Write`, `Bash`, `apply_patch`, or `notes`. |
| `subagent` | True when the transcript is under a `subagents/` directory. |
| `file` | Absolute path written by the agent. |
| `rel` | Repository-relative path, set by `buildContext`. |
| `verified` | True when the write was confirmed by a tool result that reports what landed on disk. |
| `added` | Array of `{ text, block, pos }` (or `{ h, text: null, ... }` for notes), one per added line. |

`buildContext` (`src/attribute.js`) drops events with no `ts` or no repository
path, assigns each event an index `idx`, and builds two indexes: `byHash` (all
added lines by normalized hash) and `byPath` (added lines with text, by
repository path). `coverageStart` is the earliest event time.

### Line kinds

`attributeFile` returns one record per line of the working-tree file. Each
record has a `kind`:

| Kind | Meaning | Counts toward agent share |
|---|---|---|
| `agent` | An agent wrote it and it survives unchanged, apart from formatting. | yes |
| `modified` | An agent wrote it and a person later edited it. Matched by fuzzy similarity. | yes |
| `human` | Written after transcript coverage began, with no agent match. | no (denominator only) |
| `unknown` | Predates the earliest transcript. We cannot say. | no (excluded from denominator) |
| `trivial` | Braces, blank lines, keywords. Excluded from all percentages. | no |

`summarize` computes `attributable = agent + modified + human` and
`agentShare = (agent + modified) / attributable`. `unknown` and `trivial` are
left out of the denominator on purpose: a line we cannot place is not evidence
that a person wrote it.

Each record also carries `match` (`exact`, `normalized`, `moved`, `fuzzy`),
`confidence` (`high`, `medium`, `low`), and for `modified` lines a `similarity`
and the agent's `original` text.

## 2. Attribution algorithm

`attributeFile(ctx, rel)` runs for one file. Inputs: the file's current text
(files over 2 MiB and binary files, detected by a NUL byte, are skipped), and
`git blame --line-porcelain -w -M -C` output for the same file.

### Step 0: per-line blame facts

For line `i`, `b = blame[i]`. Its commit time is:

- `now` if the line is uncommitted (`b.uncommitted`), or no blame is available;
- otherwise `max(authorTime, committerTime)`.

### Step 1: validity

An event `e` may explain line `i` only if `e.ts <= commitTime(b) + SLACK_MS`.
In words: an agent cannot be credited for a line that existed in a commit
before the agent wrote it.

`SLACK_MS = 5 * 60 * 1000`. Transcript timestamps and git timestamps come from
different clocks and can disagree slightly. Five minutes is a fixed allowance.

### Step 2: candidates

Trivial lines get no candidates and are classified `trivial` at the end.
Otherwise, the line's normalized hash is looked up in `byHash`, and only valid
entries are kept.

Normalization (`src/normalize.js`) trims, removes trailing `;` and `,`, maps
single and double quotes and backticks to `"`, collapses whitespace runs, and
removes spaces around punctuation. Formatter changes therefore do not change a
line's hash. Hashes are the first 16 hex characters of SHA-1 over the normalized
text.

### Step 3: same-file exact or normalized match

Among candidates from the same repository path, take the most recent event
(`latest` compares `ev.ts`). If its text equals the line exactly, `match` is
`exact`. Otherwise it is `normalized`. Both get `confidence: high`.

### Step 4: moved-block match

If there is no same-file candidate, cross-file candidates are considered, but
only as part of a moved block. For each candidate event `e` at position `i`,
`blockSupport` counts the run of lines around `i` that match the same event
and the same `block` id. Lines that are trivial do not break the run. Only
non-trivial matched lines count.

A candidate needs `blockSupport >= 3`. The threshold is written inline in
`attribute.js`; it is not a named constant. A single
`return null` that matches a line in another file is noise and is ignored. When
a block qualifies, the most recent such event gives `match: 'moved'` and
`confidence: medium`.

### Step 5: fuzzy match (agent-written, human-edited)

If there is still no match, the line is compared with every valid same-file
event line that has text, using character-trigram Dice similarity
(`similarity` in `src/normalize.js`, computed on normalized text, padded with
two spaces before and one after).

- Lines with normalized length under 12 characters are not fuzzy-matched.
- `FUZZY_THRESHOLD = 0.72`. A candidate must reach at least this similarity. The value was hand-picked and not tuned. Its cost shows in S5: short, lightly edited lines fall below it (held-out S5 recall 90.8%) and are not attributed to the agent.
- Ties go to the later event.
- If the best similarity is `> 0.85`, `confidence` is `medium`, otherwise `low`.

The result is `kind: modified`, `match: fuzzy`, with `similarity` (two decimals)
and `original` (the agent's text).

A token-level rule that also accepts those short lines (one changed identifier,
compared on tokens) was tried. It raised S5 recall to 94.5% on held-out seeds, but
it also raised human-as-AI beyond the pre-change interval, so it was not kept.
`docs/BENCHMARK.md` has the numbers.

### Step 6: unknown or human

If there was no match, `commitTime(b) < coverageStart - SLACK_MS` makes the line
`unknown`. Otherwise it is `human`. A line committed before the first transcript
could have come from an agent whose transcript we do not have, so it is not
called human.

Uncommitted lines use `now`, so every valid event is eligible for them.

## 3. Transcript discovery and the cache

### Discovery

Claude Code transcripts live under `~/.claude/projects` (override with
`--claude-dir` or `AGENTBLAME_CLAUDE_DIR`). Claude Code names each project
directory after the working directory with every non-alphanumeric character
replaced by `-` (`encodeProjectDir`).

`projectDirsFor` keeps directories that can hold sessions touching the
repository: the repository itself, a parent of it, or a subdirectory or
worktree under it. Both the path and its macOS form without `/private` are
tried. `--deep` skips the filter and walks everything.

Codex rollouts live under `~/.codex/sessions` (override with `--codex-dir` or
`AGENTBLAME_CODEX_DIR`). Every `*.jsonl` file is walked (`walkJsonl`, maximum
depth 6). A Codex file is parsed only if its text contains `*** Begin Patch` or `<<`.

### Parsing Claude transcripts

`parseClaudeTranscript` (`src/sources/claude.js`) reads one JSON object per
line. A prefilter skips lines that cannot change state, using literal markers
such as `"type":"user"`, `"tool_use"` and `"tool_result"`.

- Assistant `tool_use` blocks for `Edit`, `MultiEdit`, `Write` and `Bash` are
  remembered by id, with the session, working directory, model, and the prompt
  in effect.
- User `tool_result` blocks resolve those ids. A result with `is_error` is
  dropped, because nothing landed on disk.
- Events come from the result, in this order:
  1. `Bash`: `toolUseResult.bashEditDiff.files` (`verified: true`), and heredoc
     writes for files the diff does not cover (`verified: false`).
  2. Any tool with `toolUseResult.structuredPatch`: the added lines
     (`verified: true`).
  3. `type: "create"`: the whole content (`verified: true`).
  4. Fallback for older transcripts: lines from the tool input, minus lines that
     appear in `originalFile` (`verified: false`). Git history filters the rest.
- A user message with text becomes the current prompt. Messages marked `isMeta`,
  messages that begin with `<system-reminder>`, `<task-notification>`, or
  `<local-command-*>`, and interrupted-request notices do not. A slash command
  becomes `/name args`.

### Parsing Codex rollouts

`parseCodexRollout` (`src/sources/codex.js`) reads Codex rollouts in the format
of `openai/codex` at commit `d0b140efb5d326ae481d77aaf40b925226a74cae`.
Validated against fixtures built from the openai/codex rollout schema at commit
`d0b140efb5d326ae481d77aaf40b925226a74cae`; not yet tested on real user
sessions. The fixtures and their source paths are in `test/fixtures/codex/`.

- Every line is `{ timestamp, type, payload }`. The types read are
  `session_meta` (`payload.cwd`, `payload.id`), `turn_context` (`payload.cwd`,
  `payload.model`), `response_item` and `event_msg`. The model comes only from
  `turn_context`. `session_meta` has no model.
- Each event captures the cwd, model and prompt in effect when its call was
  made. The prompt is the latest user-role `message` that is not injected
  context: `# AGENTS.md instructions`, `<environment_context>`,
  `<user_shell_command>` or `<turn_aborted>`.
- `apply_patch` is a freeform tool. Its call is a `custom_tool_call` with
  `name: "apply_patch"` and the patch in `input`, not in JSON `arguments`. Its
  result is a `custom_tool_call_output` whose `output` is a plain string.
- A patch is recorded only if it landed. The result must start with
  `Success. Updated the following files:`, or an `event_msg` `patch_apply_end`
  for the call must report `success: true` (that event wins when present).
  Verification failures (`apply_patch verification failed:`) are dropped.
- `*** Move to:` renames the file being updated, so later hunks belong to the
  new path.
- Shell writes come from `function_call` with name `exec_command`, whose
  `arguments` JSON holds `cmd` and `workdir`. The command goes through
  `heredocWrites`, as in the Claude source. A write is dropped when there is no
  result, or when the result shows a non-zero exit (`Process exited with code N`).
  That exit-code text has been seen only in the sandbox-denial path of the
  source, so the check is best effort.
- Events keep the Claude event shape. Codex events always carry
  `verified: false`.
- Not yet confirmed: the exit-code text in ordinary exec results, and the wording
  of the summary lines after `Success. Updated the following files:` for a move.
  Only the first line is read.

### Cache

`cachedTranscript` (`src/cache.js`) keeps parsed events per transcript.

- Location: `$XDG_CACHE_HOME/agentblame/v2` or `~/.cache/agentblame/v2`.
- Key: SHA-1 of `namespace + absolute path`. The namespace is `codex-v2\0` for
  Codex, empty for Claude. Codex's namespace changed with its parser; the older
  `codex\0` entries are no longer read.
- An entry is valid only while the file's size and mtime are unchanged.
- Writes go to a temporary file and are then renamed into place.
- `CACHE_VERSION` names the directory. Bump it whenever a parser changes what
  it emits, or old entries will be reused. The current value is `v2`, bumped for
  heredoc support.
- Entries hold every event in the file, not only those for one repository, so
  one cache serves every repository. Repository filtering happens in
  `buildContext`.
- `--no-cache` disables both reads and writes.

## 4. Shell heredoc parsing

Some agents create files with `Bash` rather than `Write`. A heredoc write has no
structured diff, so agentblame reads the command text (`src/sources/shell.js`).

Supported forms:

```
cat > PATH <<'EOF' ... EOF
cat <<'EOF' > PATH
cat >> PATH <<EOF ... EOF
tee PATH <<EOF ... EOF
tee -a PATH <<EOF ... EOF
```

- The delimiter may be quoted or bare. `<<-` strips leading tabs from body lines
  and the delimiter.
- Several heredocs may appear in one command, separated by `&&`, `||`, `;`, `|`,
  `&`, or newlines. The last heredoc is the command's stdin.
- `cd` is tracked, so relative paths resolve against the directory as the shell
  would see it. After `cd -` or an unresolvable `cd` target, relative paths are
  unknown and their writes are dropped.
- Paths that contain `$` or a backtick are dropped. So are `/dev/*` paths and
  unterminated heredocs.
- `>>` and `tee -a` append to an earlier body for the same file.
- Anything else that reads a heredoc (`python3 - <<EOF`, `git commit -F -`,
  `node -e`) yields nothing.

The module is a small reader, not a shell. It is deliberately conservative: when
a path or directory is not certain, the write is dropped rather than guessed.
Heredoc events are `verified: false`.

## 5. Git notes format

`agentblame notes` writes one note per commit that contains agent-written lines,
under the ref `refs/notes/agentblame` (`src/commands/notes.js`). For each added
line in the commit, it finds the most recent valid event with the same
normalized hash and the same file. Lines are grouped by event.

Note payload (JSON):

```json
{
  "v": 1,
  "tool": "agentblame",
  "entries": [
    {
      "source": "claude",
      "sessionId": "…",
      "model": "claude-…",
      "ts": 1780000000000,
      "file": "src/example.js",
      "prompt": "redacted and truncated to 400 characters",
      "lines": ["0123456789abcdef", "…"]
    }
  ]
}
```

- `lines` are line hashes, not text. Reading a note back produces events with
  `verified: true` and `text: null`. They match lines only by hash and file.
- `prompt` is omitted with `--no-prompts`.
- Notes never feed other notes (`!e.ev.fromNote`), so re-running `notes` does
  not compound.
- Reading uses `git notes --ref=agentblame list`, then `cat-file` on each note.
  A note that does not parse is ignored.
- Notes are not signed and are not checked against the repository. Any author
  can write a note that claims any line.

Default range: `HEAD` limited to commits since one day before `coverageStart`.
An explicit range overrides this.

### PR report (`agentblame pr`)

`pr <base>[..<head>]` takes the net added lines of `base...head` (`--unified=0`,
no renames) and blames them at `head` with `-w -M -C`, so each line has the time
of the commit that brought it in. A line is matched with the rule `notes` uses:
same normalized hash, same file, and event time at or before the commit time plus
five minutes. The one difference is that note-derived events are allowed, because
CI has no transcripts. Lines that match nothing are `human` when the commit is not
older than `coverageStart` (the same rule `blame` applies), and `unknown` otherwise.
Trivial lines are skipped. The `--fail-under-attributed` check counts agent and
human lines as known provenance. Moved-block and fuzzy matching are not used here,
so a line that moves to another file is not credited to the agent; it is
classed as human or unknown.

## 6. Threat model and privacy

agentblame is a local, read-only analysis tool. It makes no network calls.

Assets and exposures:

- **Transcripts** contain prompts, file contents and command output. They stay
  where Claude Code and Codex wrote them. agentblame reads them and writes only
  its own cache.
- **Prompts in outputs.** Map, note and JSON outputs pass prompts through
  `redact` (`src/redact.js`), which replaces private keys, `sk-`, `sk-ant-`,
  GitHub, Slack, AWS and Google keys, JWTs, email addresses, `password=`-style
  assignments, 40-plus character hex strings and 48-plus character base64-like
  blobs, and home-directory paths. Redaction is pattern-based and best effort. It
  will miss secrets in other forms.
- **Prompts in the terminal.** `blame` and `why` print prompt text locally.
- **Git notes** are pushed only when the user pushes `refs/notes/agentblame`.
  Anyone who can read the remote can read the notes and their prompts. Use
  `--no-prompts` when the repository is public.
- **Map files.** `agentblame map` writes a standalone HTML file. The file
  includes redacted prompts unless `--no-prompts` is given.

Integrity:

- Transcripts are not authenticated. Anyone with write access to the transcript
  directory can add or change events. Attribution is evidence, not proof.
- Notes are unsigned. A note can claim authorship it does not have.
- Parse failures are silent: a malformed line is skipped.

Out of scope: a hostile local user who edits transcripts, and anyone who reads
a teammate's terminal.

## 7. Known failure modes

- **Chat copy-paste.** Code pasted from a chat window has no agent edit behind
  it, so it is `human` (or `unknown` before coverage). This is a limit, not a
  bug.
- **Retyped lines.** A line a person retypes exactly still matches and counts as
  the agent's.
- **Generated and tool-written files.** Lines written by a build step, a code
  generator, or a migration tool are not in any agent edit, so they are `human`.
- **Generic lines.** Common lines that pass the trivial filter (for example,
  `const result = await fetch(url);`) can match an agent line in another file.
  The moved-block rule (three or more lines) limits this, and the same-file
  preference resolves most cases.
- **Formatter changes inside string literals.** Normalization maps quote styles,
  so a formatter change to the content of a string is treated as the same line.
- **Indentation-only changes.** Blame runs with `-w`, and normalization ignores
  leading whitespace. A change that only re-indents a Python block is therefore
  not a change to the line, and the line keeps its original attribution.
- **Clock skew over five minutes.** A larger offset makes a valid agent edit
  look like it came after the line's commit. The line then falls through to
  `human` or `modified`.
- **Squashed history.** The validity check compares each event with the date of
  the commit that now holds the line. After a squash, that is the squash commit,
  so git no longer shows which earlier commit introduced a line. Attribution
  then rests on the transcripts. The benchmark's S7 scenario (squash dated later
  than the sessions) passes for 20 seeds. It does not test other squash dates.
- **Codex.** Patch edits are not verified against disk. Shell heredoc writes
  are dropped only on a visible non-zero exit, so a failed write with unrecognised
  output is still recorded. The parser is validated against fixtures built from the
  openai/codex schema at commit `d0b140efb5d326ae481d77aaf40b925226a74cae`, not
  against real sessions. Repository-relative paths depend on the `cwd` recorded
  in the rollout.
- **Transcript format changes.** Unknown fields are ignored. Missing fields lead
  to dropped events, not wrong ones, so coverage can drop silently after an
  upstream format change.
- **Lines older than coverage.** Anything committed before the first transcript
  is `unknown`. Users who want those counted need older transcripts.
- **Large files.** Files over 2 MiB and binary files are skipped.
- **Repository moves and worktrees.** Paths are matched after removing the macOS
  `/private` prefix. Worktrees under `.claude/worktrees`, `.codex/worktrees` or
  `.worktrees` are mapped to their repository-relative path. Other moves can break matching.

## 8. Future work

- Verify Codex edits against the working tree and follow `*** Move to`.
- Parse other agent logs (for example, editors that record edits). Each new
  source needs a parser, a cache namespace, and fixture tests.
- Sign notes, or store a note-level checksum of the transcript, so teammates can
  tell whether a note matches a transcript they can read.
- Generate benchmark transcripts in more than one agent format, and add a
  scenario for formatter-reordered imports.
- Cache blame results per commit, so `stats` on a large repository does not run
  one `git blame` per file on every invocation.
- Sweep the trigram threshold on the development split, then report the held-out
  split once. A token-level alternative for short lines was tried and rejected
  (`docs/BENCHMARK.md`); a threshold sweep has not been run.
