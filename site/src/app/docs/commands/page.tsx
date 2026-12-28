import type { Metadata } from "next";
import { H2 } from "@/components/docs/Heading";
import { CodeBlock } from "@/components/docs/CodeBlock";
import { DocFooter } from "@/components/docs/DocFooter";
import d from "@/components/docs/docs.module.css";

export const metadata: Metadata = {
  title: "Commands · agentblame docs",
  description: "Every agentblame command and flag.",
};

const usage = `agentblame <file>[:<line>[-<end>]]   blame a file (AI vs human, per line)
agentblame why <file>:<line>         the prompt, session and model behind one line
agentblame stats [paths…]            how much of this repo agents wrote, and which prompts
agentblame map [-o file.html]        self-contained HTML provenance map
agentblame notes [<rev-range>]       store provenance in git notes (refs/notes/agentblame)
agentblame pr <base>[..<head>]       attribution for the lines a PR adds (head defaults to HEAD)`;

const flags: [string, string][] = [
  ["--json", "Machine-readable output."],
  ["--markdown", "pr: a GitHub PR comment body."],
  ["--fail-under-attributed PCT", "pr: exit 1 unless PCT% of added lines have known provenance."],
  ["--no-prompts", "Omit prompt text from map, notes and JSON output."],
  ["--no-claude", "Ignore Claude Code transcripts (~/.claude/projects)."],
  ["--no-codex", "Ignore Codex transcripts ($CODEX_HOME/sessions, default ~/.codex/sessions)."],
  ["--no-opencode", "Ignore the OpenCode log (~/.local/share/opencode/opencode.db)."],
  ["--no-notes", "Ignore refs/notes/agentblame."],
  ["--claude-dir DIR", "Transcripts location (default ~/.claude/projects)."],
  ["--deep", "Scan every Claude project dir, not only those that can touch this repo (slow)."],
  ["--no-cache", "Don't read or write the parsed-transcript cache (~/.cache/agentblame)."],
  ["--codex-dir DIR", "Codex sessions location (default ~/.codex/sessions, or $CODEX_HOME/sessions when CODEX_HOME is set)."],
  ["--opencode-db FILE", "OpenCode log location (default ~/.local/share/opencode/opencode.db)."],
  ["--top N", "Rows in stats tables (default 5)."],
  ["-o, --out FILE", "Output path for map."],
  ["-h, --help", "Show help."],
];

const examples = `agentblame src/app.ts
agentblame src/app.ts:10-40
agentblame why src/app.ts:42
agentblame stats --top 10
agentblame map -o provenance.html --no-prompts
agentblame notes
agentblame pr origin/main
agentblame pr origin/main --json
agentblame pr origin/main --markdown --no-prompts
agentblame pr origin/main --fail-under-attributed 60`;

export default function CommandsPage() {
  return (
    <>
      <h1>Commands</h1>
      <p>
        agentblame has one command for blame and five subcommands. Output from <code>--help</code>{" "}
        is copied below, so the flags here match the installed version.
      </p>

      <H2 id="synopsis">Synopsis</H2>
      <CodeBlock lang="text" code={usage} />

      <H2 id="commands">Commands</H2>
      <div className={d.tableWrap}>
        <table>
          <thead>
            <tr>
              <th scope="col">Command</th>
              <th scope="col">What it does</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row"><code>agentblame &lt;file&gt;[:&lt;line&gt;[-&lt;end&gt;]]</code></th>
              <td>
                Blames a file, or a line range in it. Each line shows its origin, its prompt and its
                text.
              </td>
            </tr>
            <tr>
              <th scope="row"><code>agentblame why &lt;file&gt;:&lt;line&gt;</code></th>
              <td>
                The prompt, model, session and transcript behind one line. It also prints a command to
                resume the session, and for a subagent&apos;s edit the task it was given.
              </td>
            </tr>
            <tr>
              <th scope="row"><code>agentblame stats [paths…]</code></th>
              <td>
                Share of attributable lines written by agents, the prompts that produced the most
                surviving code, and the most agent-written files.
              </td>
            </tr>
            <tr>
              <th scope="row"><code>agentblame map [-o file.html]</code></th>
              <td>A self-contained HTML provenance map, with redacted prompts unless{" "}
                <code>--no-prompts</code> is given.</td>
            </tr>
            <tr>
              <th scope="row"><code>agentblame notes [&lt;rev-range&gt;]</code></th>
              <td>
                Stores attribution in git notes under <code>refs/notes/agentblame</code>. Without a
                range it covers commits since transcript coverage began.
              </td>
            </tr>
            <tr>
              <th scope="row"><code>agentblame pr &lt;base&gt;[..&lt;head&gt;]</code></th>
              <td>
                Attribution for the lines a pull request adds. The head defaults to <code>HEAD</code>.
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <H2 id="options">Options</H2>
      <div className={d.tableWrap}>
        <table>
          <thead>
            <tr>
              <th scope="col">Flag</th>
              <th scope="col">Meaning</th>
            </tr>
          </thead>
          <tbody>
            {flags.map(([flag, meaning]) => (
              <tr key={flag}>
                <th scope="row"><code>{flag}</code></th>
                <td>{meaning}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <H2 id="environment">Environment</H2>
      <ul>
        <li>
          <code>AGENTBLAME_CLAUDE_DIR</code> sets the Claude Code transcripts location when{" "}
          <code>--claude-dir</code> is not given.
        </li>
        <li>
          <code>AGENTBLAME_CODEX_DIR</code> sets the Codex sessions location when{" "}
          <code>--codex-dir</code> is not given.
        </li>
        <li>
          <code>CODEX_HOME</code> moves the Codex home. <code>OPENCODE_DB</code> (an absolute path) sets
          the OpenCode log, and <code>XDG_DATA_HOME</code> moves its default directory.
        </li>
        <li>
          <code>XDG_CACHE_HOME</code> moves the parse cache.
        </li>
        <li>
          <code>NO_COLOR</code> turns off colored output.
        </li>
      </ul>

      <H2 id="examples">Examples</H2>
      <CodeBlock lang="bash" code={examples} />

      <H2 id="cache">Cache</H2>
      <p>
        Parsed transcripts are cached under <code>~/.cache/agentblame/v3</code> (or{" "}
        <code>$XDG_CACHE_HOME/agentblame/v3</code>). Use{" "}
        <code>--no-cache</code> to skip reading and writing the cache. How the cache is keyed is
        described in <a href="/docs/how-it-works">How it works</a>.
      </p>

      <DocFooter slug="commands" />
    </>
  );
}
