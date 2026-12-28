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
          and <code>Bash</code> tool calls. Events from subagents are included. A subagent&apos;s edit
          shows the person&apos;s prompt, and the task the subagent was given is kept beside it.
        </li>
        <li>
          Files created with a shell heredoc are found from the command text, and their events are
          marked unverified. The forms that are read are listed below.
        </li>
        <li>
          Codex sessions are read from their rollouts. A patch counts when the harness records that it
          landed. Codex support is experimental. See <a href="/docs/accuracy">Accuracy</a> for what has
          been validated.
        </li>
        <li>
          OpenCode sessions are read from its SQLite log. This is experimental too. See{" "}
          <a href="#opencode">OpenCode log</a>.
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
      <p>
        A line&apos;s agent edits are looked for in its own file, in the file&apos;s earlier names
        when it was renamed with <code>git mv</code>, and under the path git blame reports for the
        line when it was first written. A moved or fuzzy match must also be no later than the
        line&apos;s author date. A rebase keeps the author date of older lines and gives them a new
        committer date, so this stops older human lines from matching later agent edits.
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
              <th scope="row"><code>reflowed</code></th>
              <td>A formatter wrapped or joined a statement, and its text matches an agent line.</td>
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

      <H2 id="reflow">Formatter wraps and joins</H2>
      <p>
        A formatter can wrap a long statement over several lines, or join several lines into one.
        Neither changes the normalized text of a line, so the lines are matched as a group. The text
        is compared without whitespace and semicolons, with quote characters treated as the same.
        A comma before a closing bracket is ignored, because a formatter adds or removes it.
      </p>
      <ul>
        <li>
          <strong>Wrapped.</strong> A run of two to 60 consecutive lines whose text equals one agent
          line is credited to that agent line. Each line of the run that is not already matched gets
          the <code>reflowed</code> match. The agent edit must be no later than the earliest commit
          time in the run, plus the five-minute allowance.
        </li>
        <li>
          <strong>Joined.</strong> One line whose text equals two or more consecutive lines of one
          agent edit is credited to that edit. The latest such edit wins.
        </li>
      </ul>
      <p>
        A changed argument or a changed word breaks the match, so reflow does not credit a line that a
        person edited after the formatter ran.
      </p>

      <H2 id="fuzzy">Matching edited lines</H2>
      <p>
        If no rule above matches a line, it is compared with each agent line from the same paths
        using character-trigram Dice similarity, computed on normalized text and padded with two spaces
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
              <th scope="row">Longest run of lines for a wrapped match</th>
              <td>60 lines</td>
            </tr>
            <tr>
              <th scope="row">Shortest text for a wrapped or joined match</th>
              <td>12 characters, without whitespace and semicolons</td>
            </tr>
            <tr>
              <th scope="row">Largest file that is attributed</th>
              <td>2 MiB. Larger files and binary files (NUL byte) are skipped.</td>
            </tr>
            <tr>
              <th scope="row">Claude Code transcripts read line by line</th>
              <td>Above 256 MiB. <code>AGENTBLAME_MAX_READ_BYTES</code> sets the limit.</td>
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
        project directories that can hold sessions touching the repository. Those include the
        directories of other checkouts of the repository, which <code>git worktree list</code> finds
        wherever they live. <code>--deep</code> scans all of them, which is slower.
      </p>
      <p>
        Parse failures are silent. A malformed line is skipped. Missing fields lead to dropped
        events, not wrong ones, so coverage can fall without an error after a change in the
        transcript format.
      </p>

      <H2 id="claude">Claude Code transcripts</H2>
      <ul>
        <li>
          A user message with text becomes the current prompt. A compaction summary is not a prompt,
          so it does not replace the prompt the person gave.
        </li>
        <li>
          A prompt typed while the agent is working is read as a prompt. Queued notifications and
          messages from other agents are not.
        </li>
        <li>
          A copy of an edit that a resumed or forked session wrote again is counted once, with the
          earlier session.
        </li>
      </ul>

      <H2 id="codex">Codex rollouts</H2>
      <p>
        Codex rollouts live under <code>$CODEX_HOME/sessions</code>, or <code>~/.codex/sessions</code>{" "}
        when <code>CODEX_HOME</code> is not set. <code>--codex-dir</code> and{" "}
        <code>AGENTBLAME_CODEX_DIR</code> override both. When the directory is named{" "}
        <code>sessions</code>, the <code>archived_sessions</code> directory next to it is read too. A
        rollout named <code>rollout-*.jsonl.zst</code> is read on Node 22.15 or newer. On older Node
        it is skipped, and one line on stderr says how many were skipped. A Codex file is parsed only
        if its text contains <code>*** Begin Patch</code> or <code>&lt;&lt;</code>.
      </p>
      <ul>
        <li>
          Each line is <code>{"{ timestamp, type, payload }"}</code>. The types read are{" "}
          <code>session_meta</code> (the first one only), <code>turn_context</code> (working directory
          and model), <code>response_item</code> and <code>event_msg</code>.
        </li>
        <li>
          A patch counts when the harness records that it landed. The record is an{" "}
          <code>item_completed</code> event with a <code>FileChange</code> item, or a{" "}
          <code>patch_apply_end</code> event in older logs. Those events are verified. Without a
          record, the call&apos;s output must have a line that starts with <code>Success. Updated the
          following files:</code>, and the event is unverified. Verification failures and rejections are dropped.
        </li>
        <li>
          A shell command with a heredoc counts when its exit status is 0, or when the process is still
          running. The status comes from the harness&apos;s <code>CommandExecution</code> item, or from
          the result text. A command with no result is dropped.
        </li>
        <li>
          A patch that moves a file (<code>*** Move to:</code>) makes later hunks belong to the new path.
        </li>
        <li>
          A rollout whose <code>session_meta</code> says it is a subagent gives its events the{" "}
          <code>subagent</code> flag.
        </li>
        <li>
          A user message is a prompt when the harness marks it as user-authored. In logs without that
          mark, a message is a prompt unless it starts with a harness wrapper such as{" "}
          <code>&lt;environment_context&gt;</code>.
        </li>
        <li>
          codex-cli 0.180.0 writes paginated history. Older versions wrote legacy history, where a fork
          copies its parent&apos;s lines. The same tool call found twice is counted once.
        </li>
      </ul>
      <p>
        The parser is checked against logs written by codex-cli 0.180.0 and against the openai/codex
        source at tag <code>rust-v0.180.0</code>. The fixtures are in <code>test/fixtures/codex/</code>.
      </p>

      <H2 id="opencode">OpenCode log</H2>
      <ul>
        <li>
          The log is one SQLite file. agentblame uses <code>$OPENCODE_DB</code> when it is an absolute
          path, then <code>$XDG_DATA_HOME/opencode/opencode.db</code>, then{" "}
          <code>~/.local/share/opencode/opencode.db</code>. <code>--opencode-db FILE</code> overrides
          all three, and <code>--no-opencode</code> turns the source off.
        </li>
        <li>
          The log is read on every run and is not cached.
        </li>
        <li>
          It is read with <code>node:sqlite</code> on Node 22.13 or newer, or with the{" "}
          <code>sqlite3</code> command otherwise. Both open the file read-only. The file is not opened
          as immutable, so rows still in the write-ahead log are read. If neither reader is available,
          one line is printed to stderr and nothing is read.
        </li>
        <li>
          The log has two generations of tables. The newer one holds <code>session_v2</code>,{" "}
          <code>session_message</code> and <code>session_part</code>. The older one holds{" "}
          <code>session</code>, <code>message</code> and <code>part</code>. A session that has a row in
          the newer tables is read from there only.
        </li>
        <li>
          A user message&apos;s text is the prompt. A subagent session&apos;s events carry the prompt
          its parent had when the subagent started, and the subagent&apos;s own user message is kept as
          its task.
        </li>
        <li>
          An edit is taken from the diff in the tool result when there is one, and is verified then.
          Otherwise the tool input is used and is unverified, except for a file the write created. A
          shell command counts only when the tool reports exit code 0. Its writes follow the heredoc
          rules below.
        </li>
        <li>
          A tool call copied into a forked session is counted once, with the earlier session.
        </li>
      </ul>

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
          <code>cd</code> is followed, and so are <code>NAME=literal</code> assignments, <code>$HOME</code>,{" "}
          <code>$PWD</code> and <code>( ... )</code> subshells. After <code>cd -</code>, or when a{" "}
          <code>cd</code> target cannot be resolved, relative paths are unknown and their writes are
          dropped.
        </li>
        <li>
          A write is dropped when agentblame cannot be sure it happened. That covers a write inside{" "}
          <code>if</code>, <code>for</code>, <code>while</code>, <code>until</code>, <code>case</code>,{" "}
          <code>select</code> or a function body, a write after <code>||</code>, a write inside{" "}
          <code>$(...)</code>, and a path that uses a variable with no known literal value.
        </li>
        <li>
          A write is also dropped when a later command in the same line removes or moves the file:{" "}
          <code>rm</code>, <code>mv</code>, <code>unlink</code>, <code>truncate</code>,{" "}
          <code>sed -i</code>, or a git command such as <code>git rm</code> or <code>git checkout</code>.
        </li>
        <li>
          Paths that are <code>/dev/*</code>, and unterminated heredocs, are dropped.
        </li>
        <li>
          Other commands that read a heredoc, such as <code>python3 - &lt;&lt;EOF</code>,{" "}
          <code>git commit -F -</code> or <code>node -e</code>, produce no events.
        </li>
      </ul>

      <H2 id="cache">Transcript cache</H2>
      <p>
        Parsed transcripts are cached under <code>$XDG_CACHE_HOME/agentblame/v3</code>, or{" "}
        <code>~/.cache/agentblame/v3</code> when that variable is not set. An entry is reused only
        while the transcript file&apos;s size and modification time are unchanged. Writes go to a
        temporary file that is then renamed into place. <code>--no-cache</code> turns off both reads
        and writes. The OpenCode log is not cached.
      </p>

      <DocFooter slug="how-it-works" />
    </>
  );
}
