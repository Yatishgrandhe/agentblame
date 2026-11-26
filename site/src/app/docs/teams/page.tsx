import type { Metadata } from "next";
import { REPO_URL } from "@/site.config";
import { H2 } from "@/components/docs/Heading";
import { CodeBlock } from "@/components/docs/CodeBlock";
import { DocFooter } from "@/components/docs/DocFooter";
import d from "@/components/docs/docs.module.css";

export const metadata: Metadata = {
  title: "Git notes & CI · agentblame docs",
  description: "Share attribution through git notes, run agentblame pr in CI, and use the GitHub Action.",
};

// The action path follows the repository this site is built from.
const actionRef = `${REPO_URL.replace("https://github.com/", "")}/action@main`;

const workflow = `name: agentblame
on:
  pull_request:

permissions:
  contents: read
  pull-requests: write   # needed to post the PR comment

jobs:
  attribution:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0   # required: the base commit and every PR commit must be present

      - uses: ${actionRef}   # pin a tag or commit SHA in real use
        with:
          fail-under-attributed: '50'            # optional`;

const shareNotes = `agentblame notes                                             # on the machine with the transcripts
git push origin refs/notes/agentblame                      # share them`;

const fetchNotes = `git fetch origin refs/notes/agentblame:refs/notes/agentblame   # teammates fetch them`;

const prExamples = `agentblame pr origin/main                  # terminal summary: % agent, lines by kind, per file, top prompts
agentblame pr origin/main --json           # machine-readable
agentblame pr origin/main --markdown       # a GitHub PR comment body
agentblame pr origin/main --markdown --no-prompts
agentblame pr origin/main --fail-under-attributed 60   # exit 1 if under 60% of added lines have known provenance`;

export default function TeamsPage() {
  return (
    <>
      <h1>Git notes &amp; CI</h1>
      <p>
        Attribution can travel with the repository. Git notes carry it between machines, and{" "}
        <code>agentblame pr</code> and the GitHub Action use those notes in CI, where there are no
        transcripts.
      </p>

      <H2 id="notes">Share attribution with git notes</H2>
      <p>
        <code>agentblame notes</code> writes a note for each commit that contains agent-written lines.
        The notes are stored under <code>refs/notes/agentblame</code>, not in your branches.
      </p>
      <CodeBlock lang="bash" code={shareNotes} />
      <p>
        Each note records the source, session, model, time, file, a redacted prompt and a hash of each
        line. Notes hold line hashes, not line text. The prompt is left out with{" "}
        <code>--no-prompts</code>. Without a range, <code>notes</code> covers HEAD, limited to commits
        from one day before transcript coverage began. Notes are not signed, and they are never checked
        against the repository, so treat them as a record of what the author claimed.
      </p>

      <H2 id="fetch">Read teammates&apos; notes</H2>
      <p>
        After teammates push their notes, fetch them. Blame, why, stats and map then give the same
        answers without anyone&apos;s transcripts.
      </p>
      <CodeBlock lang="bash" code={fetchNotes} />
      <div className={d.note}>
        <p>
          Pushing notes shares their prompts with everyone who can read the remote. Use{" "}
          <code>--no-prompts</code> when the repository is public.
        </p>
      </div>

      <H2 id="pr">Attribute a pull request</H2>
      <p>
        <code>agentblame pr &lt;base&gt;[..&lt;head&gt;]</code> attributes the lines a pull request adds.
        It takes the net added lines of <code>base...head</code>, and blames them at <code>head</code>.
        The head defaults to <code>HEAD</code>.
      </p>
      <CodeBlock lang="bash" code={prExamples} />
      <p>
        In CI there are usually no transcripts, so the report relies on git notes. Lines that no note
        or transcript covers show as <code>unknown</code>, not <code>human</code>. Moved-block and fuzzy
        matching are not used by <code>pr</code>, so a line that moves to another file is not credited
        to the agent.
      </p>
      <p>
        <code>--fail-under-attributed</code> checks provenance coverage, not quality. It can require
        that agent-heavy pull requests carry notes. It cannot tell whether the code is good.
      </p>

      <H2 id="action">GitHub Action</H2>
      <p>
        The composite action in <code>action/</code> runs the report on pull requests. It writes the
        report to the job summary and posts or updates one PR comment. The comment is found by a hidden{" "}
        <code>&lt;!-- agentblame --&gt;</code> marker, so re-runs edit the same comment. It runs the
        zero-dependency CLI from the repository, so no npm install is needed.
      </p>
      <CodeBlock lang="yaml" code={workflow} />
      <div className={d.tableWrap}>
        <table>
          <thead>
            <tr>
              <th scope="col">Input</th>
              <th scope="col">Default</th>
              <th scope="col">Meaning</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row"><code>base</code></th>
              <td>The PR base commit</td>
              <td>Revision to diff against.</td>
            </tr>
            <tr>
              <th scope="row"><code>comment</code></th>
              <td><code>true</code></td>
              <td>Post or update one PR comment.</td>
            </tr>
            <tr>
              <th scope="row"><code>fail-under-attributed</code></th>
              <td>empty (no check)</td>
              <td>Exit 1 unless this percentage of added lines has known provenance.</td>
            </tr>
            <tr>
              <th scope="row"><code>prompts</code></th>
              <td><code>false</code></td>
              <td>
                Include redacted, truncated prompt text. Off by default, because the comment is visible
                to everyone who can read the PR.
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <H2 id="action-notes">Notes on the action</H2>
      <ul>
        <li>
          <code>fetch-depth: 0</code> is required. The action diffs against the base commit, and{" "}
          <code>git blame</code> needs the history of the PR commits.
        </li>
        <li>
          The action reads notes under <code>refs/notes/agentblame</code> and fetches them. It does not
          create them. Without notes or transcripts, every added line shows as <code>unknown</code>.
        </li>
        <li>
          A line is <strong>agent</strong> when a note or transcript matches its text in the same file,
          with an edit time no later than the commit that added it, five minutes of skew allowed. A line
          is <strong>human</strong> when nothing matches it and its commit is newer than the earliest
          note or transcript. Everything else is <strong>unknown</strong>. Unknown is not human.
        </li>
        <li>
          <code>fail-under-attributed</code> checks provenance coverage. It does not check code quality.
        </li>
        <li>
          Pull requests from forks get a read-only token. The comment step then prints a warning, and the
          report still appears in the job summary.
        </li>
        <li>The action never merges, approves or changes labels.</li>
      </ul>

      <DocFooter slug="teams" />
    </>
  );
}
