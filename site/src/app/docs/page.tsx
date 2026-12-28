import type { Metadata } from "next";
import { H2 } from "@/components/docs/Heading";
import { CodeBlock } from "@/components/docs/CodeBlock";
import { DocFooter } from "@/components/docs/DocFooter";

export const metadata: Metadata = {
  title: "Quickstart · agentblame docs",
  description: "Install agentblame, blame a file, and read the prompt behind a line.",
};

const blameExample = `$ NO_COLOR=1 node bin/agentblame.js src/normalize.js:1-12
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
11 AI opus-5-5        〃                                        │     .replace(/\\r$/, '')
12 AI opus-5-5        〃                                        │     .trim()`;

export default function QuickstartPage() {
  return (
    <>
      <h1>Quickstart</h1>
      <p>
        agentblame shows which lines in a file an AI agent wrote, which ones a person changed
        afterward, and the prompt behind each one. It reads the session logs that Claude Code,
        Codex and OpenCode already keep on your machine. Nothing leaves the machine.
      </p>

      <H2 id="requirements">Requirements</H2>
      <ul>
        <li>Node 20 or later.</li>
        <li>git. Run agentblame inside a git repository, because blame and history come from git.</li>
        <li>
          Transcripts on this machine: Claude Code sessions in <code>~/.claude/projects</code>,
          Codex sessions in <code>~/.codex/sessions</code> (or <code>$CODEX_HOME/sessions</code>),
          and OpenCode&apos;s log in <code>~/.local/share/opencode/opencode.db</code>. A line with no
          transcript behind it shows as <code>?</code>.
        </li>
        <li>
          OpenCode&apos;s log is read with Node 22.13 or newer, or with the <code>sqlite3</code> command.
        </li>
      </ul>
      <p>The CLI has no npm dependencies. You do not need an account.</p>

      <H2 id="first-blame">Blame a file</H2>
      <p>Run it on any file in a repository. With no install, use npx:</p>
      <CodeBlock lang="bash" code="npx agentblame src/app.ts" />
      <p>
        You can also blame a line range. This output is from the agentblame repository itself,
        with prompt text replaced by <code>(prompt)</code>:
      </p>
      <CodeBlock lang="text" code={blameExample} />
      <p>Each row has three parts:</p>
      <ul>
        <li>
          The origin: <code>AI</code> for a line the agent wrote, <code>AI~</code> for a line the
          agent wrote and a person then edited, <code>human</code> for a line a person wrote after
          transcripts began, and <code>?</code> for a line older than the earliest transcript.
        </li>
        <li>
          The note column, which holds the prompt that produced the line. Lines without a match
          show no prompt.
        </li>
        <li>The line of code.</li>
      </ul>

      <H2 id="why">Ask why about one line</H2>
      <p>
        Point at a line to see the full prompt, the model, the session and the transcript file.
        For Claude Code, Codex and OpenCode sessions it also prints a command to resume the session.
        For an edit made by a subagent, it also prints the task the subagent was given.
      </p>
      <CodeBlock lang="bash" code="npx agentblame why src/normalize.js:9" />

      <H2 id="stats">Totals for a repository</H2>
      <p>
        <code>stats</code> reports the share of attributable lines that agents wrote, the prompts
        that produced the most surviving code, and the files with the most agent-written lines.
      </p>
      <CodeBlock lang="bash" code="npx agentblame stats" />

      <H2 id="map">Open a map in the browser</H2>
      <p>
        <code>map</code> writes one self-contained HTML file. Prompts are included, redacted, unless
        you pass <code>--no-prompts</code>. Review the file before you share it.
      </p>
      <CodeBlock lang="bash" code={`npx agentblame map -o provenance.html\nnpx agentblame map -o provenance.html --no-prompts`} />

      <H2 id="share">Share attribution with your team</H2>
      <p>
        <code>notes</code> stores attribution in git notes under <code>refs/notes/agentblame</code>,
        so teammates see the same answers without your transcripts. See{" "}
        <a href="/docs/teams">Git notes &amp; CI</a> for how to push and fetch them.
      </p>
      <CodeBlock lang="bash" code="npx agentblame notes" />

      <H2 id="next">Where to go next</H2>
      <ul>
        <li>
          <a href="/docs/commands">Commands</a> lists every command and flag.
        </li>
        <li>
          <a href="/docs/how-it-works">How it works</a> explains how each line gets its origin.
        </li>
        <li>
          <a href="/docs/accuracy">Accuracy</a> has the benchmark numbers and their limits.
        </li>
      </ul>

      <DocFooter slug="" />
    </>
  );
}
