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
