# Codex rollout fixtures

Two kinds of file live here. Say which one you are touching.

## `real-*.jsonl`: written by the real codex-cli 0.180.0

Made on 2026-12-28 with the real `codex` binary (`codex-cli 0.180.0`, Homebrew), not hand-written.
Nothing in them is a real session: the model side was a local mock of the OpenAI Responses API
(streaming SSE on 127.0.0.1) that returned scripted tool calls, so every prompt, patch and file is invented.

How they were made:

- `CODEX_HOME` was a throwaway directory, `HOME` a throwaway directory, a throwaway git repo.
- `config.toml` defined one custom `model_provider` whose `base_url` was the mock, a dummy key,
  `approval_policy = "never"`, `sandbox_mode = "workspace-write"`, analytics, feedback and update checks off,
  `model = "gpt-5.5"` (a slug in the binary's bundled catalog, so the real tool set is offered:
  freeform `apply_patch`, `exec_command`, `write_stdin`; `shell_command` is no longer a tool).
  Every non-loopback connection was sent to a dead proxy, so nothing could reach a real server.
- The mock answered each model request from a script: `apply_patch` add, update, move, delete, a failing
  patch, `exec_command` heredocs that succeed, exit 3 after writing, are denied by the sandbox, a python
  heredoc, `apply_patch <<'EOF'` through the shell, a command that outlives `yield_time_ms`;
  `codex exec resume --last`, `codex exec fork`, a subagent spawn (`--subagents`, `multi_agent_v1`),
  a compaction (`model_auto_compact_token_limit`), `codex exec --worktree`, `codex archive`,
  `codex migrate-rollouts --apply`, and the `local_thread_store_compression` feature.
- The mock, driver and sanitiser are not kept in this repo. Nothing here needs them to run.

Then the rollouts were trimmed by a script (`make_fixtures.py`, not kept): dropped the lines the parser never
reads and that carry long system text (developer messages, `world_state`, `token_usage_record`,
`token_count`, `thread_settings_applied`), `base_instructions`, permission profiles and `metadata` blocks;
shortened `<environment_context>` and the AGENTS.md text; rewrote local paths to `/work/demo` style paths and
every id (uuids, `msg_`/`ctc_`/`fc_` ids, commit hashes) to made-up ones. Line shapes, key names, call ids
(`call_add`, ...), result text and timestamps are as written by the binary.

| File | Run | What it shows |
|---|---|---|
| `real-edits-resume.jsonl` | `codex exec`, then `codex exec resume --last` | add, parallel update + add, move, delete, two failed patches, heredocs (ok / exit 3 / sandbox denied / python), `apply_patch` through the shell, and a resumed turn appended to the same file |
| `real-fork.jsonl` | `codex exec fork <id>` | a fork holds only its new lines; `session_meta.forked_from_id` points at the parent |
| `real-subagent-parent.jsonl`, `real-subagent-child.jsonl` | `--subagents`, spawn + `wait_agent` | the child is its own file (`thread_source: "subagent"`); the parent gets a `<subagent_notification>` user message |
| `real-subagent-aborted.jsonl` | the parent finished before the child | a child patch whose result is `aborted by user after 0.1s` |
| `real-compaction.jsonl` | `model_auto_compact_token_limit = 1000` | a `compacted` line in the middle of a turn |
| `real-slow-exec.jsonl` | `yield_time_ms: 1000`, `sleep 3`, `exit 2` | `Process running with session ID`, then a `write_stdin` poll; the `CommandExecution` item carries the exit code |
| `real-unsupported-shell.jsonl` | a model that calls `shell_command` | `unsupported call: shell_command`, and `patch rejected: writing outside of the project` |
| `real-agents-md.jsonl` | repo with an `AGENTS.md` | one user message holding both AGENTS.md and the environment |
| `real-worktree.jsonl` | `codex exec --worktree` | the session cwd is `<CODEX_HOME>/worktrees/<id>/<repo>`, not the repo |
| `real-migrated.jsonl` | `codex migrate-rollouts --apply` on `add-file.jsonl` | the real binary rewrote a legacy rollout: it adds `ordinal`, `history_mode: "paginated"`, turns `patch_apply_end` into `item_completed` `FileChange`, and drops `turn_context` |

Facts these pin down (all from the binary, not from its source):

- Rollouts are `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<utc>-<thread id>.jsonl`. `codex archive` moves one to
  `$CODEX_HOME/archived_sessions/` (flat). New threads are `history_mode: "paginated"`.
- A tool result is `Exit code: 0\nWall time: ...\nOutput:\nSuccess. Updated the following files:\nA path\n`,
  not a bare `Success.`. Failures: `apply_patch verification failed: ...`, `patch rejected: ...`.
- `exec_command` results: `Chunk ID: ..\nWall time: ..\nProcess exited with code N\n...` or
  `Process running with session ID N`.
- In paginated mode `event_msg` carries `item_completed` with `FileChange` (`changes`: `add{content}`,
  `update{unified_diff, move_path}`, `delete{content}`; `status`) and `CommandExecution` (`exit_code`), keyed by
  the model's `call_id`. There is no `patch_apply_end` or `exec_command_end`.
- A resume appends to the same file. A fork file starts with its own `session_meta` and contains only its own turn.
- User messages are labelled: `internal_chat_message_metadata_passthrough.content_item_kinds` is `["user.text"]`
  for what a person typed.

Compressed rollouts (`rollout-*.jsonl.zst`, only with `features.local_thread_store_compression = true`, files
older than 7 days, written by a background worker at startup) were also produced by the real binary: one
zstd frame, same directory, same name plus `.zst`, mtime kept. They are not stored here; the tests compress a
fixture with `zlib.zstdCompressSync` instead.

## Older fixtures, hand-written from the openai/codex source

`add-file.jsonl`, `update-and-failed.jsonl` and `shell-heredoc.jsonl` are in the **legacy** history format
(no `history_mode`), written by hand to match `openai/codex` at commit
`d0b140efb5d326ae481d77aaf40b925226a74cae`. No binary available here writes that format any more, so nothing
about them is proven against a real log. They stand in for rollouts written by older CLI versions.

Schema sources (paths in that repo): `codex-rs/history/src/lib.rs` (`RolloutLine`),
`codex-rs/protocol/src/protocol.rs` (`SessionMeta`, `TurnContextItem`, `PatchApplyEndEvent`, `FileChange`),
`codex-rs/protocol/src/models.rs` (`ResponseItem`), `codex-rs/core/src/tools/handlers/apply_patch_spec.rs`,
`codex-rs/core/assets/tools/apply_patch.lark`, `codex-rs/core/src/context/*` (the user-role wrappers).

- `add-file.jsonl`: one `apply_patch` that adds a file, with the `patch_apply_end` event.
- `update-and-failed.jsonl`: a successful patch with two hunks and a `*** Move to`, then a failed patch with no event.
- `shell-heredoc.jsonl`: `exec_command` writing a file through a heredoc, and a `python3 - <<EOF` call that writes
  no named file. Their results use the `Exit code: 0\nWall time: ...` form.
