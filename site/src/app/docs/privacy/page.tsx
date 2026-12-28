import type { Metadata } from "next";
import { H2 } from "@/components/docs/Heading";
import { DocFooter } from "@/components/docs/DocFooter";

export const metadata: Metadata = {
  title: "Privacy · agentblame docs",
  description: "What agentblame reads, what it writes, and how prompts are redacted.",
};

export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy</h1>
      <p>
        agentblame runs on your machine. It makes no network calls and has no telemetry. Nothing is
        uploaded.
      </p>

      <H2 id="reads">What it reads</H2>
      <ul>
        <li>
          <code>~/.claude/projects</code>, where Claude Code keeps its session transcripts.
        </li>
        <li>
          <code>~/.codex/sessions</code>, where Codex keeps its rollouts (or <code>$CODEX_HOME/sessions</code>),
          and the <code>archived_sessions</code> directory next to it.
        </li>
        <li>
          OpenCode&apos;s database, <code>~/.local/share/opencode/opencode.db</code> (or the path set by{" "}
          <code>OPENCODE_DB</code>, <code>XDG_DATA_HOME</code> or <code>--opencode-db</code>). It is
          opened read-only, by <code>node:sqlite</code> or by the <code>sqlite3</code> command.
        </li>
        <li>
          Your git repository, through <code>git blame</code>, git history and{" "}
          <code>git worktree list</code>.
        </li>
      </ul>
      <p>
        Transcripts contain prompts, file contents and command output. They stay where Claude Code,
        Codex and OpenCode wrote them. agentblame reads them and writes only its own cache.
      </p>

      <H2 id="writes">What it writes</H2>
      <ul>
        <li>
          A parse cache under <code>~/.cache/agentblame/v3</code> (or <code>$XDG_CACHE_HOME/agentblame/v3</code>).
          Use <code>--no-cache</code> to turn it off.
        </li>
        <li>
          Output you ask for: terminal text, <code>--json</code>, an HTML file from <code>map -o</code>,
          or git notes under <code>refs/notes/agentblame</code> from <code>notes</code>.
        </li>
      </ul>
      <p>
        Git notes are written to your repository only. They reach a remote only when you push{" "}
        <code>refs/notes/agentblame</code>.
      </p>

      <H2 id="redaction">Redaction</H2>
      <p>
        Prompts are scrubbed before they appear in a map, a git note or JSON output. Redaction replaces:
      </p>
      <ul>
        <li>private keys and tokens: <code>sk-</code>, <code>sk-ant-</code>, GitHub, Slack, AWS and Google keys, and JWTs</li>
        <li>email addresses</li>
        <li>password assignments, such as <code>password=</code></li>
        <li>hex strings of 40 or more characters, and base64-like blobs of 48 or more characters</li>
        <li>home directory paths</li>
      </ul>
      <p>
        Redaction is pattern-based and best effort. It will miss secrets in other forms. Review a map or
        a note before you share it.
      </p>

      <H2 id="no-prompts">Turning prompts off</H2>
      <p>
        <code>--no-prompts</code> removes prompt text entirely from <code>map</code>, <code>notes</code>{" "}
        and <code>--json</code> output. Use it for public repositories and for any output that leaves
        your machine.
      </p>
      <p>
        <code>blame</code> and <code>why</code> print prompt text to your terminal. Anyone reading your
        terminal can see it.
      </p>

      <H2 id="limits">What is not protected</H2>
      <ul>
        <li>
          Transcripts are not authenticated. Anyone with write access to the transcript directory can add or
          change events, so attribution is evidence, not proof.
        </li>
        <li>Notes are unsigned. A note can claim authorship it does not have.</li>
        <li>
          Anyone who can read a git remote can read the notes pushed to it, and the prompts in them.
        </li>
      </ul>

      <DocFooter slug="privacy" />
    </>
  );
}
