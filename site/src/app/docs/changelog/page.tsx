import type { Metadata } from "next";
import { H2 } from "@/components/docs/Heading";
import { DocFooter } from "@/components/docs/DocFooter";

export const metadata: Metadata = {
  title: "Changelog · agentblame docs",
  description: "What shipped in each agentblame release.",
};

export default function ChangelogPage() {
  return (
    <>
      <h1>Changelog</h1>

      <H2 id="unreleased">Unreleased</H2>
      <ul>
        <li>
          OpenCode sessions are read from its SQLite log, experimental. Flags: <code>--no-opencode</code>{" "}
          and <code>--opencode-db FILE</code>.
        </li>
        <li>
          <code>why</code> prints a resume command for Codex (<code>codex resume</code>) and OpenCode
          (<code>opencode --session</code>). For a subagent&apos;s edit it prints the task the subagent was
          given.
        </li>
        <li>
          Claude Code: a compaction summary is no longer reported as the prompt. Prompts typed while the
          agent works are read. Subagent edits show the person&apos;s prompt. Copies made by resumed or
          forked sessions are counted once.
        </li>
        <li>
          Codex: reads the current record types, archived sessions and <code>.jsonl.zst</code> rollouts
          (Node 22.15 or newer). <code>CODEX_HOME</code> sets the Codex home. Where the harness records what a
          patch changed, that record is used.
        </li>
        <li>
          Edits made in git worktrees of the repository are mapped back to it, wherever the worktree lives.
        </li>
        <li>
          A line that a formatter wrapped or joined keeps its author. The match is <code>reflowed</code>,
          with medium confidence.
        </li>
        <li>
          Files renamed with <code>git mv</code> keep their history. Each line&apos;s origin path from git
          blame is used when matching.
        </li>
        <li>
          A moved or fuzzy match must be no later than the line&apos;s author date, so a rebase no longer
          credits older human lines to later agent edits.
        </li>
        <li>
          Bash heredoc writes follow <code>cd</code>, literal variable assignments, <code>$HOME</code>,{" "}
          <code>$PWD</code> and subshells.
        </li>
        <li>
          The parse cache moves to version <code>v3</code>. Claude Code transcripts over 256 MiB are read
          line by line.
        </li>
        <li>
          Faster on large repositories. On a synthetic history of 10,001 commits and 1,500 files,{" "}
          <code>stats</code> went from 94 to 18 seconds and <code>map</code> from 129 to 18 seconds. Both use
          more memory (about 680 MB instead of 430 MB in that test). <code>notes</code> reads git in batches.
        </li>
        <li>
          The accuracy benchmark has 33 scenarios: the original S1 to S10 and 23 hard cases, S11 to S33.
        </li>
      </ul>

      <H2 id="v0-1-1">v0.1.1</H2>
      <p>
        <time dateTime="2026-11-26">2026-11-26</time>
      </p>
      <ul>
        <li>
          First npm release. Same code as v0.1.0, which never reached npm because that version number
          was already used by the name&apos;s previous owner. <code>agentblame --version</code> now reads
          the version from <code>package.json</code>.
        </li>
      </ul>

      <H2 id="v0-1-0">v0.1.0</H2>
      <p>
        <time dateTime="2026-11-26">2026-11-26</time>
      </p>
      <ul>
        <li>
          Commands: <code>blame</code> (<code>agentblame &lt;file&gt;</code>), <code>why</code>,{" "}
          <code>stats</code>, <code>map</code>, <code>notes</code> and <code>pr</code>.
        </li>
        <li>
          A GitHub Action that runs the <code>pr</code> report on pull requests, writes the job summary,
          and posts or updates one comment.
        </li>
        <li>
          Codex support, experimental. Validated against fixtures built from the openai/codex rollout
          schema at commit <code>d0b140efb5d326ae481d77aaf40b925226a74cae</code>. Not yet tested on real
          user sessions.
        </li>
        <li>
          Heredoc attribution. Files created with a Bash heredoc (<code>cat</code> or <code>tee</code>)
          are found from the command text and marked unverified.
        </li>
        <li>
          A parsed-transcript cache under <code>~/.cache/agentblame</code>, with <code>--no-cache</code> to
          turn it off.
        </li>
        <li>
          An accuracy benchmark on synthetic repositories with known authorship (<code>npm run bench</code>),
          with ten scenarios and 20 seeds each. See <a href="/docs/accuracy">Accuracy</a>.
        </li>
      </ul>

      <DocFooter slug="changelog" />
    </>
  );
}
