# Codex rollout fixtures

These rollouts are hand-written to match the rollout schema in
`openai/codex` at commit `d0b140efb5d326ae481d77aaf40b925226a74cae` (main, read with `gh api`).
They are not captured from a real Codex session.

Schema sources (paths in that repo):

- `codex-rs/history/src/lib.rs`: `RolloutLine` (`timestamp`, flattened `RolloutItem`), `RolloutItem`.
- `codex-rs/history/src/rollout_payload.rs`: wire tags `session_meta`, `turn_context`, `response_item`, `event_msg`.
- `codex-rs/protocol/src/protocol.rs`: `SessionMeta` (`id`, `cwd`), `TurnContextItem` (`cwd`, `model`), `PatchApplyEndEvent`, `FileChange`, `ThreadHistoryMode` (default `Legacy`).
- `codex-rs/protocol/src/models.rs`: `ResponseItem` (`message`, `function_call`, `function_call_output`, `custom_tool_call`, `custom_tool_call_output`, `local_shell_call`), `ContentItem` (`input_text`, `output_text`), `FunctionCallOutputPayload` (serialized as a plain string).
- `codex-rs/core/src/tools/handlers/apply_patch_spec.rs`: `apply_patch` is a freeform (custom) tool, so its patch arrives in `input`.
- `codex-rs/core/assets/tools/apply_patch.lark`: patch grammar, including `*** Move to:`.
- `codex-rs/apply-patch/src/lib.rs`, `file_update.rs`, `codex-rs/core/src/tools/handlers/apply_patch.rs`: success text (`Success. Updated the following files:`) and failure text (`apply_patch verification failed: ...`).
- `codex-rs/core/src/tools/handlers/shell_spec.rs`: `exec_command` takes `cmd` and `workdir`.
- `codex-rs/core/src/context/contextual_user_message.rs`, `user_instructions.rs`, `user_shell_command.rs`, `turn_aborted.rs`: the wrappers for injected user-role messages.

Fields the parser does not read (`permission_profile`, `git`, `ordinal`, ids on
items, and similar) are omitted for brevity.

- `add-file.jsonl`: one `apply_patch` that adds a file, with the `patch_apply_end` event.
- `update-and-failed.jsonl`: a successful patch with two hunks and a `*** Move to`, then a failed patch with no event.
- `shell-heredoc.jsonl`: `exec_command` writing a file through a heredoc, and a `python3 - <<EOF` call that writes no named file.
