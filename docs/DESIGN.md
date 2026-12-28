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
four sources (Claude Code, Codex, OpenCode and git notes) and share one shape:

| Field | Meaning |
|---|---|
| `source` | `claude`, `codex`, `opencode`, or `notes` (a git note read back in). |
| `sessionId` | Session identifier from the transcript. |
| `ts` | Epoch milliseconds of the assistant message that issued the tool call (or the note's timestamp). |
| `model` | Model name as recorded, or null. |
| `prompt` | The most recent user prompt before the write. |
| `promptTs` | Time of that prompt. |
| `agentTask` | For a subagent's event: the task the parent gave it. `prompt` is then the person's prompt. |
| `transcript` | Path of the transcript file (absent for notes). For OpenCode, the database path. |
| `tool` | Claude Code: `Edit`, `MultiEdit`, `Write` or `Bash`. Codex: the call name (`apply_patch`, `exec_command`, `local_shell`). OpenCode: the lower-case tool name (`edit`, `write`, `multiedit`, `patch`, `apply_patch`, `bash`, `shell`). Notes: `notes`. |
| `subagent` | True for a subagent's event: a file under `subagents/` (Claude Code), a rollout whose `session_meta` says `thread_source` is `subagent` (Codex), or a child session (OpenCode). |
| `file` | Absolute path written by the agent. |
| `rel` | Repository-relative path, set by `buildContext`. |
| `verified` | True when the write was confirmed by a tool result or a harness record that reports what landed on disk. |
| `added` | Array of `{ text, block, pos }` (or `{ h, text: null, ... }` for notes), one per added line. |

`buildContext` (`src/attribute.js`) drops events with no `ts` or no repository
path, assigns each event an index `idx`, and builds two indexes: `byHash` (all
added lines by normalized hash) and `byPath` (added lines with text, by
repository path). `coverageStart` is the earliest event time. A file in another
checkout of the repository (a git worktree) maps to the same repository path
(`relPathFor`).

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

Each record also carries `match` (`exact`, `normalized`, `moved`, `reflowed`,
`fuzzy`), `confidence` (`high`, `medium`, `low`), and for `modified` lines a
`similarity` and the agent's `original` text.

## 2. Attribution algorithm

`attributeFile(ctx, rel)` runs for one file. Inputs: the file's current text
(files over 2 MiB and binary files, detected by a NUL byte, are skipped), and
`git blame --line-porcelain -w -M -C` output for the same file. For each line,
blame gives the commit, the author and committer times, and `origPath`: the
path the line had in the commit that introduced it (`filename` in the porcelain
output, read per line).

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

Moved and fuzzy matches also need `e.ts <= authorTime(b) + SLACK_MS`. A rebase
keeps the author date of a line written before the agent edit and gives it a
new committer date. Without this rule, an older human line could match a later
agent edit.

### Step 2: candidates

Trivial lines get no candidates and are classified `trivial` at the end.
Otherwise, the line's normalized hash is looked up in `byHash`, and only valid
entries are kept.

Normalization (`src/normalize.js`) trims, removes trailing `;` and `,`, maps
single and double quotes and backticks to `"`, collapses whitespace runs, and
removes spaces around punctuation. Formatter changes therefore do not change a
line's hash. Hashes are the first 16 hex characters of SHA-1 over the normalized
text.

The paths a line's candidates may come from (its pool) are the file itself, its
rename aliases, and `origPath`. A rename alias is an earlier path that at least
half of the file's non-trivial lines came from, and that no longer exists in the
working tree (`renameAliases`). A file renamed with `git mv` therefore keeps its
agent edits.

### Step 3: same-file exact or normalized match

Among candidates from the line's pool, take the most recent event
(`latest` compares `ev.ts`). If its text equals the line exactly, `match` is
`exact`. Otherwise it is `normalized`. Both get `confidence: high`.

### Step 3b: reflowed lines

A formatter can wrap one statement over several lines, or join several lines
into one. Neither changes a line's normalized hash, so these are matched as a
group. `pathIndex` keeps, per path, the canonical text of each agent line.

`compact` removes whitespace and semicolons, and maps `'` and backticks to `"`.
Commas stay. `canonical` also removes a comma that comes directly before `)`,
`]` or `}`, because a formatter adds or removes it. Both are applied to the
text being compared.

- **Split (wrapped).** A run of lines `i..j` whose joined canonical text equals
  one agent line. The run is at most `REFLOW_MAX_LINES = 60` lines, and the
  joined text is at least `REFLOW_MIN_LEN = 12` characters. Each non-trivial
  line of the run that is not already matched gets the event, with
  `match: 'reflowed'` and `confidence: medium`. The event must have
  `ts <= min(commitTime of the run) + SLACK_MS`.
- **Join.** One line whose canonical text equals two or more consecutive added
  lines of one hunk (the same `block`, consecutive `pos`). The latest such event
  wins, and `valid` applies as in step 1. `START_KEY_LEN = 8` characters index
  the agent lines that can open a run, so a join does not scan every run.

The run is compared as a whole, so a changed argument or word stops the match.

### Step 4: moved-block match

If there is no candidate in the pool, candidates from other paths are considered,
but only as part of a moved block. For each candidate event `e` at position `i`,
`blockSupport` counts the run of lines around `i` that match the same event
and the same `block` id. Lines that are trivial do not break the run. Only
non-trivial matched lines count.

A candidate needs `blockSupport >= 3` and a valid author date (step 1). The
threshold is written inline in `attribute.js`; it is not a named constant. A
single `return null` that matches a line in another file is noise and is
ignored. When a block qualifies, the most recent such event gives
`match: 'moved'` and `confidence: medium`.

### Step 5: fuzzy match (agent-written, human-edited)

If there is still no match, the line is compared with every valid event line
from the line's pool that has text, using character-trigram Dice similarity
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
worktree under it. The directories of every other checkout of the repository
(from `git worktree list`, wherever they live) are included too. Both the path
and its macOS form without `/private` are tried. `--deep` skips the filter and
walks everything.

Codex rollouts live under `$CODEX_HOME/sessions`, or `~/.codex/sessions` when
`CODEX_HOME` is not set. `--codex-dir` or `AGENTBLAME_CODEX_DIR` override both.
When the directory is named `sessions`, the sibling `archived_sessions`
directory is read too. Files named `rollout-*.jsonl` and `rollout-*.jsonl.zst`
are found by a recursive walk (`walkRollouts`). A `.jsonl.zst` file is read
with `zlib.zstdDecompressSync`, which needs Node 22.15 or newer. Without it, the
file is skipped and one line goes to stderr with the count. A Codex file is
parsed only if its text contains `*** Begin Patch` or `<<`.

The OpenCode log is one SQLite file. Its location is `$OPENCODE_DB` when that is
an absolute path, else `$XDG_DATA_HOME/opencode/opencode.db`, else
`~/.local/share/opencode/opencode.db` (`opencodeDb`). `--opencode-db FILE`
overrides all three, and `--no-opencode` turns the source off.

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
     writes for files the diff does not cover (`verified: false`). The diff is
     used only when the comparison was clean: it is not `unavailable`, `shared`
     or `screened`, the hunks add up to the stated line counts, and the command
     is not a `git checkout`, `pull`, `merge` or similar that brings in other
     people's text.
  2. Any tool with `toolUseResult.structuredPatch`: the added lines
     (`verified: true`).
  3. `type: "create"`: the whole content (`verified: true`).
  4. Fallback for older transcripts: lines from the tool input, minus lines that
     appear in `originalFile` (`verified: false`). Git history filters the rest.
- A user message with text becomes the current prompt. Messages marked `isMeta`,
  messages that begin with `<system-reminder>`, `<task-notification>`, or
  `<local-command-*>`, and interrupted-request notices do not. A slash command
  becomes `/name args`.
- A compaction summary (`isCompactSummary`, or `isVisibleInTranscriptOnly`) is
  not a prompt, so it does not replace the prompt the person gave.
- A prompt typed while the agent works is logged as a `queued_command`
  attachment. It is read as a prompt when a person typed it. Notifications,
  peer agents and reminders are not.
- A subagent's file (under `subagents/`) gives its events `agentTask`, the task
  the parent gave it. `resolveSessions` then sets the prompt to the person's
  prompt, found from the parent session's timeline.
- A resumed or forked session can repeat the earlier session's lines, with the
  same tool-use ids. `resolveSessions` drops those copies, so the edit is
  counted once.

### Parsing Codex rollouts

`parseCodexRollout` (`src/sources/codex.js`) reads Codex rollouts. It is checked
against logs written by codex-cli 0.180.0 and against the openai/codex source at
tag `rust-v0.180.0`. The fixtures and their source notes are in
`test/fixtures/codex/`.

- Every line is `{ timestamp, type, payload }`. The types read are
  `session_meta` (only the first one, for the file's own id, working directory
  and subagent flag), `turn_context` (`payload.cwd`, `payload.model`),
  `response_item` and `event_msg`. The model comes only from `turn_context`.
  Later `session_meta` lines copied from an ancestor are ignored.
- Each event captures the cwd, model and prompt in effect when its call was
  made. A user-role message is a prompt when the harness marks it user-authored
  (its `content_item_kinds` has a `user.*` kind). In logs without that mark, a
  message is a prompt unless it starts with a harness wrapper, such as
  `# AGENTS.md instructions`, `<environment_context>` or `<turn_aborted>`.
- Two history modes exist. `paginated` is what codex-cli 0.180.0 writes for new
  threads. `legacy` is what older versions wrote. A paginated fork holds only
  its new lines and points at its parent (`forked_from_id`). A legacy fork
  copies the parent's lines, so the same call can appear twice.
- A patch counts from the harness's record of what landed. In paginated history
  that is an `event_msg` `item_completed` with a `FileChange` item (`status`,
  `changes`). In legacy history it is an `event_msg` `patch_apply_end` (`success`,
  `changes`). Both carry `changes`, which the harness keeps for the paths that
  changed. Events from a record are `verified: true`. A record that says the
  patch failed produces nothing.
- Without a record, `apply_patch` is a freeform tool. Its call is a
  `custom_tool_call` with `name: "apply_patch"` and the patch in `input`. The
  result is a `custom_tool_call_output` whose `output` must have a line that
  starts with `Success. Updated the following files:`. Verification failures
  (`apply_patch verification failed:`) and rejections are dropped. These events
  are `verified: false`.
- `apply_patch <<'EOF'` run through the shell tool is read as a patch, not as a
  file write.
- `*** Move to:` renames the file being updated, so later hunks belong to the
  new path. In a `changes` record, `move_path` names the new path.
- Shell writes come from `function_call` with a shell tool name
  (`exec_command`), whose `arguments` JSON holds `cmd` and `workdir`, and from
  `local_shell_call`. The command goes through `heredocWrites`, as in the Claude
  source. A write is kept only when the exit status is 0 or the process is still
  running. The status comes from the `CommandExecution` item's `exit_code` when
  the harness has it. Otherwise it comes from the result header
  (`Process exited with code N`, or `Exit code: N`). A result with no status
  drops the write. These events are `verified: false`.
- A rollout whose `session_meta` marks it as a subagent (`thread_source`
  `subagent`) gives its events `subagent: true`.

### Parsing OpenCode's log

`loadOpencodeEvents` (`src/sources/opencode.js`) reads the database on each run.
It is not cached. The file has two generations of tables. The newer one is
`session_v2`, `session_message` and `session_part`. The older one is `session`,
`message` and `part`. A session with a row in the newer tables is read from
there only, so a copied session is counted once.

- The reader is `node:sqlite` on Node 22.13 or newer, or the `sqlite3` command
  otherwise (`sqlite3 -readonly -json`). Both open the file read-only. The file
  is not opened with `immutable=1`, so rows still in the write-ahead log are
  read. If neither reader is available, one line goes to stderr, with no SQL text
  and no row values, and nothing is read.
- The SQL stays within the features of SQLite 3.39. Every JSON column is checked
  with `json_valid()` before `json_extract()` reads it, because SQLite does not
  promise the order in which `AND` terms run.
- A user message's text parts, in order, are the prompt.
- A subagent's session (one with a parent) uses the prompt its nearest ancestor
  had when the subagent started. Its own user message is kept as `agentTask`.
- An edit uses the diff in the tool result when there is one, and is verified
  then (`metadataFiles`). Otherwise the tool input is used and is unverified,
  except for a file the write created. A shell command counts only when the tool
  reports exit code 0 (`shellWrites`), and its writes follow the heredoc rules in
  section 4.
- A tool call copied into a forked session is counted once. The earlier session
  wins.

### Cache

`cachedTranscript` (`src/cache.js`) keeps parsed events per transcript.

- Location: `$XDG_CACHE_HOME/agentblame/v3` or `~/.cache/agentblame/v3`.
- Key: SHA-1 of `namespace + absolute path`. The namespace is `codex-v3\0` for
  Codex, empty for Claude. Codex's namespace changed with its parser; the older
  `codex-v2\0` and `codex\0` entries are no longer read.
- An entry is valid only while the file's size and mtime are unchanged.
- Writes go to a temporary file and are then renamed into place.
- `CACHE_VERSION` names the directory. Bump it whenever a parser changes what
  it emits, or old entries will be reused. The current value is `v3`. `v2`
  added heredoc support. `v3` covers Claude Code 2.1.3xx log changes: compaction
  summaries, queued prompts, subagent links and trusted diffs.
- A transcript over 256 MiB (`MAX_READ_BYTES`, or `AGENTBLAME_MAX_READ_BYTES`)
  is read line by line, if its parser can take lines. Claude Code transcripts
  can. Codex rollouts are still read whole.
- Entries hold every event in the file, not only those for one repository, so
  one cache serves every repository. Repository filtering happens in
  `buildContext`.
- `--no-cache` disables both reads and writes.

## 4. Shell heredoc parsing

Some agents create files with `Bash` rather than `Write`. A heredoc write has no
structured diff, so agentblame reads the command text (`src/sources/shell.js`,
`scanShell`). Claude Code, Codex and OpenCode all use the same reader.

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
- `cd` is followed, so relative paths resolve against the directory as the shell
  would see it. After `cd -` or an unresolvable `cd` target, relative paths are
  unknown and their writes are dropped.
- `NAME=literal` assignments, `$HOME`, `$PWD` and `( ... )` subshells are
  followed. Any other variable makes the path unknown, and its write is dropped.
- A write is dropped when the reader cannot be sure it happened. That covers a
  write inside `if`, `for`, `while`, `until`, `case`, `select` or a function
  body, a write after `||`, and a write inside `$(...)`.
- A write is dropped when a later command in the same line rewrites or removes
  the file, and names it by full path or by file name. The commands are `rm`,
  `mv`, `unlink`, `truncate`, `ed`, `ex`, `sponge`, `shred`, `sed -i`, `perl -i`,
  and git commands such as `git rm`, `git mv`, `git checkout` and `git restore`.
- Paths that resolve to `/dev/*` and unterminated heredocs are dropped.
- `>>` and `tee -a` append to an earlier body for the same file.
- Anything else that reads a heredoc (`python3 - <<EOF`, `git commit -F -`,
  `node -e`) yields nothing.

The Claude Code source also applies these rules to a `Bash` call's result:

- A write in a background command is used only when nothing ran before it that
  could have failed (`lead`). A background command reports success at once.
- An interrupted command's heredoc writes are skipped.
- Lines of an unquoted heredoc body that contain `$`, a backtick or a backslash
  are skipped. The shell would have changed them, so they are not what was
  written.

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
- Reading runs `git notes --ref=agentblame list` once. Then one
  `git cat-file --batch` reads every note. The reply for each note is parsed by
  its byte size, so a note with non-ASCII text is read correctly. A note that
  does not parse is ignored.
- `notes` reads the commits in batches of 400, one `git log --no-walk --stdin`
  process for each batch (`BATCH`).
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
human lines as known provenance. Moved-block, reflow and fuzzy matching are not
used here, so a line that moves to another file is not credited to the agent; it
is classed as human or unknown.

## 6. Threat model and privacy

agentblame is a local, read-only analysis tool. It makes no network calls.
The only programs it runs are `git` (`src/git.js`) and, for OpenCode when
`node:sqlite` is not available, the `sqlite3` command (`src/sources/opencode.js`),
both on the local machine.

Assets and exposures:

- **Transcripts** contain prompts, file contents and command output. They stay
  where Claude Code, Codex and OpenCode wrote them. agentblame reads them and
  writes only its own cache.
- **OpenCode database.** It is opened read-only. Errors are printed as one line
  with no SQL text and no row values.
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
- **Formatter changes to a wrapped statement.** Reflow matches the joined text
  only. If the formatter also changes a word or an argument, the run is not
  credited.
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
  A squash merge given an older date than the agent's edit loses that edit's
  credit.
- **Rebases.** An exact or normalized match uses the later of a line's author
  and committer dates. A moved or fuzzy match uses the author date only, so a
  rebase cannot credit older human lines to a later agent edit.
- **Codex.** A patch counts when the harness's record says it landed. The disk is
  not checked for it. A patch read from the call alone is unverified. Shell
  heredoc writes count only with exit status 0 or a running process. The parser
  is checked against logs from codex-cli 0.180.0 and the openai/codex source at
  tag `rust-v0.180.0`, not against many real sessions. Repository-relative paths
  depend on the `cwd` recorded in the rollout.
- **OpenCode.** It is experimental. A shell write the reader cannot follow (see
  section 4) is not counted. The OpenCode log is read each run, so a large log
  adds to every run.
- **Transcript format changes.** Unknown fields are ignored. Missing fields lead
  to dropped events, not wrong ones, so coverage can drop silently after an
  upstream format change.
- **Lines older than coverage.** Anything committed before the first transcript
  is `unknown`. Users who want those counted need older transcripts.
- **Large files.** Files over 2 MiB and binary files are skipped.
- **Repository moves and worktrees.** Paths are matched after removing the macOS
  `/private` prefix. Other checkouts of the repository are found with
  `git worktree list`, wherever they live, and their files map to the same
  repository-relative path. A path under `.claude/worktrees`, `.codex/worktrees`
  or `.worktrees` also maps to its repository-relative path. Other moves can break
  matching.

## 8. Future work

- Verify Codex edits against the working tree.
- Parse other agent logs (for example, editors that record edits). Each new
  source needs a parser, a cache namespace, and fixture tests.
- Sign notes, or store a note-level checksum of the transcript, so teammates can
  tell whether a note matches a transcript they can read.
- Generate benchmark transcripts in more than one agent format.
- Cache blame results per commit, so `stats` on a large repository does not run
  one `git blame` per file on every invocation.
- Sweep the trigram threshold on the development split, then report the held-out
  split once. A token-level alternative for short lines was tried and rejected
  (`docs/BENCHMARK.md`); a threshold sweep has not been run.
