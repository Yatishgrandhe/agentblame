import type { Metadata } from "next";
import { H2 } from "@/components/docs/Heading";
import { CodeBlock } from "@/components/docs/CodeBlock";
import { DocFooter } from "@/components/docs/DocFooter";
import d from "@/components/docs/docs.module.css";

export const metadata: Metadata = {
  title: "How it works · agentblame docs",
  description: "How agentblame turns agent transcripts and git history into a kind for each line.",
};

const heredocForms = `cat > PATH <<'EOF' ... EOF
cat <<'EOF' > PATH
cat >> PATH <<EOF ... EOF
tee PATH <<EOF ... EOF
tee -a PATH <<EOF ... EOF`;

export default function HowItWorksPage() {
  return (
    <>
      <h1>How it works</h1>
      <p>
        agentblame works in four steps. It reads what each agent edit put on disk, matches those
        lines against the current file, checks the order of events with git, and then labels each
        line with a kind and a confidence.
      </p>

      <H2 id="read-edits">1. Read what the agent wrote</H2>
      <p>
        Claude Code records the result of each edit. agentblame uses the lines that landed on disk,
        from the structured patch or the diff for a Bash edit. Edits that failed or were rejected
        are dropped, because nothing was written.
      </p>
      <ul>
        <li>
          Claude Code events come from <code>Edit</code>, <code>MultiEdit</code>, <code>Write</code>{" "}
          and <code>Bash</code> tool calls. Events from subagents are included.
        </li>
        <li>
          Files created with a shell heredoc are found from the command text, and their events are
          marked unverified. The forms that are read are listed below.
        </li>
        <li>
          Codex <code>apply_patch</code> edits are supported experimentally. See{" "}
          <a href="/docs/accuracy">Accuracy</a> for what has been validated.
        </li>
        <li>
          Transcripts from older Claude Code versions, without a structured diff, fall back to the
          tool input. Git history then decides which lines count.
        </li>
      </ul>

      <H2 id="match-lines">2. Match lines, ignoring formatting</H2>
      <p>
        Before lines are compared, agentblame normalizes them. Trimming, quote style, trailing{" "}
        <code>;</code> and <code>,</code>, whitespace runs and spaces around punctuation are ignored.
        Running a formatter afterwards does not change who wrote a line.
      </p>
      <p>
        Each normalized line is hashed with SHA-1 and the first 16 hex characters are kept. Trivial
        lines, such as braces, blank lines and a bare <code>return;</code>, are never attributed.
      </p>

      <H2 id="check-git">3. Check the order of events with git</H2>
      <p>
        An agent edit can explain a line only if it happened no later than the commit that
        introduced the line, with five minutes of allowed clock skew. An agent cannot be credited
        for a line that already existed.
      </p>
      <p>
        Blame runs with <code>git blame --line-porcelain -w -M -C</code>, so reformatted and moved
        code keeps its origin. A block of at least three consecutive lines from one agent edit is
        credited when it moves to another file.
      </p>

      <H2 id="kinds">4. Assign a kind and a confidence</H2>
      <p>Each line gets one kind:</p>
      <div className={d.tableWrap}>
        <table>
          <thead>
            <tr>
              <th scope="col">Kind</th>
              <th scope="col">Meaning</th>
              <th scope="col">Counts toward agent share</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row"><code>agent</code></th>
              <td>An agent wrote the line and it survives, apart from formatting.</td>
              <td>Yes</td>
            </tr>
            <tr>
              <th scope="row"><code>modified</code></th>
              <td>An agent wrote the line and a person later edited it. Matched by fuzzy similarity.</td>
              <td>Yes</td>
            </tr>
            <tr>
              <th scope="row"><code>human</code></th>
              <td>Written after transcript coverage began, with no agent match.</td>
              <td>No. It is in the denominator only.</td>
            </tr>
            <tr>
              <th scope="row"><code>unknown</code></th>
              <td>Predates the earliest transcript. agentblame cannot say who wrote it.</td>
              <td>No. It is left out of the denominator.</td>
            </tr>
            <tr>
              <th scope="row"><code>trivial</code></th>
              <td>Braces, blank lines, keywords and similar lines.</td>
              <td>No. Excluded from all percentages.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        The agent share is <code>(agent + modified) / (agent + modified + human)</code>. Unknown
        lines are left out on purpose: a line we cannot place is not evidence that a person wrote it.
      </p>
      <p>Each line also records how it matched and how confident the match is:</p>
      <div className={d.tableWrap}>
        <table>
          <thead>
            <tr>
              <th scope="col">Match</th>
              <th scope="col">When it applies</th>
              <th scope="col">Confidence</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row"><code>exact</code></th>
              <td>Same-file match with the same text.</td>
              <td>high</td>
            </tr>
            <tr>
              <th scope="row"><code>normalized</code></th>
              <td>Same-file match after normalization.</td>
              <td>high</td>
            </tr>
            <tr>
              <th scope="row"><code>moved</code></th>
              <td>A block of at least three lines from one agent edit, found in another file.</td>
              <td>medium</td>
            </tr>
            <tr>
              <th scope="row"><code>fuzzy</code></th>
              <td>
                A <code>modified</code> line that is similar to the agent&apos;s version. Shown with a
                similarity score and the original text.
              </td>
              <td>medium if similarity is above 0.85, otherwise low</td>
            </tr>
          </tbody>
        </table>
      </div>

      <H2 id="fuzzy">Matching edited lines</H2>
      <p>
        If no rule above matches a line, it is compared with each same-file agent line using
        character-trigram Dice similarity, computed on normalized text and padded with two spaces
        before and one after. A line needs a similarity of at least 0.72 to count as{" "}
        <code>modified</code>. That threshold was chosen by hand and was not tuned. As a result,
        short, lightly edited lines often fall below it and are not credited to the agent. The
        benchmark shows the effect on scenario S5.
      </p>
      <p>Lines whose normalized text is shorter than 12 characters are not fuzzy-matched.</p>

      <H2 id="constants">Constants</H2>
      <div className={d.tableWrap}>
        <table>
          <thead>
            <tr>
              <th scope="col">Setting</th>
              <th scope="col">Value</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Clock skew allowance</th>
              <td>5 minutes</td>
            </tr>
            <tr>
              <th scope="row">Fuzzy similarity threshold</th>
              <td>0.72 (medium confidence above 0.85)</td>
            </tr>
            <tr>
              <th scope="row">Minimum normalized length for fuzzy matching</th>
              <td>12 characters</td>
            </tr>
            <tr>
              <th scope="row">Minimum block size for a moved match</th>
              <td>3 consecutive lines</td>
            </tr>
            <tr>
              <th scope="row">Largest file that is attributed</th>
              <td>2 MiB. Larger files and binary files (NUL byte) are skipped.</td>
            </tr>
            <tr>
              <th scope="row">Hash</th>
              <td>First 16 hex characters of SHA-1 over the normalized line</td>
            </tr>
          </tbody>
        </table>
      </div>

      <H2 id="transcripts">Transcript discovery and parsing</H2>
      <p>
        Claude Code keeps one directory per working directory under <code>~/.claude/projects</code>,
        with each non-alphanumeric character replaced by <code>-</code>. agentblame reads only the
        project directories that can hold sessions touching the repository. <code>--deep</code>{" "}
        scans all of them, which is slower.
      </p>
      <p>
        Codex rollouts live under <code>~/.codex/sessions</code>. A Codex file is parsed only if
        its text contains <code>*** Begin Patch</code> or a heredoc marker. Codex support follows
        the openai/codex rollout format at commit{" "}
        <code>d0b140efb5d326ae481d77aaf40b925226a74cae</code>. It has been checked against fixtures
        built from that schema, not against real user sessions.
      </p>
      <p>
        Parse failures are silent. A malformed line is skipped. Missing fields lead to dropped
        events, not wrong ones, so coverage can fall without an error after a change in the
        transcript format.
      </p>

      <H2 id="heredocs">Shell heredoc writes</H2>
      <p>
        Some agents create files with Bash instead of the Write tool. agentblame reads these forms of
        heredoc:
      </p>
      <CodeBlock lang="text" code={heredocForms} />
      <ul>
        <li>The delimiter may be quoted or bare. <code>&lt;&lt;-</code> strips leading tabs.</li>
        <li>
          Several heredocs can appear in one command, separated by <code>&amp;&amp;</code>,{" "}
          <code>||</code>, <code>;</code>, <code>|</code>, <code>&amp;</code> or newlines.
        </li>
        <li>
          <code>cd</code> is tracked. After <code>cd -</code>, or when a <code>cd</code> target
          cannot be resolved, relative paths are unknown and their writes are dropped.
        </li>
        <li>
          Paths that contain <code>$</code> or a backtick are dropped, as are <code>/dev/*</code>{" "}
          paths and unterminated heredocs.
        </li>
        <li>
          Other commands that read a heredoc, such as <code>python3 - &lt;&lt;EOF</code>,{" "}
          <code>git commit -F -</code> or <code>node -e</code>, produce no events.
        </li>
      </ul>

      <H2 id="cache">Transcript cache</H2>
      <p>
        Parsed transcripts are cached under <code>$XDG_CACHE_HOME/agentblame/v2</code>, or{" "}
        <code>~/.cache/agentblame/v2</code> when that variable is not set. An entry is reused only
        while the transcript file&apos;s size and modification time are unchanged. Writes go to a
        temporary file that is then renamed into place. <code>--no-cache</code> turns off both reads
        and writes.
      </p>

      <DocFooter slug="how-it-works" />
    </>
  );
}
