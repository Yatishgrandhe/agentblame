import type { Metadata } from "next";
import { H2 } from "@/components/docs/Heading";
import { CodeBlock } from "@/components/docs/CodeBlock";
import { DocFooter } from "@/components/docs/DocFooter";
import { benchDev, benchHeldout } from "@/components/docs/benchData";
import {
  RealTable,
  ScenarioTable,
  SensitivityTable,
  devGenerated,
  devLines,
  devRuntime,
  devScenarioCount,
  devSeeds,
  heldoutOverall,
  interval,
  pct,
  realClaudeVersion,
  realModel,
  realOverall,
  realCi,
  realTotals,
  realTaskCount,
} from "@/components/docs/BenchTables";

export const metadata: Metadata = {
  title: "Accuracy · agentblame docs",
  description: "How agentblame scores on synthetic repositories with known authorship, and where it fails.",
};

const reproduce = `npm run bench                       # development split
node bench/run.js --heldout         # held-out split
node bench/run.js --sensitivity     # development split without the coverage anchor`;

export default function AccuracyPage() {
  const generatedDay = devGenerated.slice(0, 10);

  return (
    <>
      <h1>Accuracy</h1>
      <p>
        agentblame is measured on synthetic repositories whose authorship is known in advance. The
        headline estimate comes from the held-out split: {heldoutOverall.lines.toLocaleString("en-US")}{" "}
        lines across {benchHeldout.scenarios.length} scenarios, with seeds that were never used to tune the
        tool. On those lines, precision is {pct(heldoutOverall.precision, 2)} (95% interval{" "}
        {interval(heldoutOverall.precisionCI, 2)}), recall is {pct(heldoutOverall.recall)} (
        {interval(heldoutOverall.recallCI)}), and kind accuracy is {pct(heldoutOverall.kindAccuracy)} (
        {interval(heldoutOverall.kindAccuracyCI)}). Person-written lines predicted as agent-written are{" "}
        {pct(heldoutOverall.humanAsAI, 2)} ({interval(heldoutOverall.humanAsAICI, 2)}).
      </p>
      <p>
        The held-out run was generated {benchHeldout.generated.slice(0, 10)}. The benchmark is synthetic,
        so these figures do not predict results on real code. The real-session results further down are
        the closest check on that point.
      </p>

      <H2 id="held-out">Held-out split</H2>
      <p>
        Each scenario has {benchHeldout.seeds} seeds, and each seed is a new repository. Seeds for this
        split are disjoint from the development split. Intervals are 95% percentile bootstrap intervals
        over seeds, from {benchHeldout.ci.resamples.toLocaleString("en-US")} resamples. Overall figures pool
        the counts of every scenario.
      </p>
      <ScenarioTable split={benchHeldout} />

      <H2 id="development">Development split</H2>
      <p>
        The tool was tuned on these {devSeeds} seeds per scenario, so these numbers are optimistic. Generated{" "}
        {generatedDay}, {devLines.toLocaleString("en-US")} lines across {devScenarioCount} scenarios.
      </p>
      <ScenarioTable split={benchDev} />
      <p>
        Precision is the share of lines predicted as agent-written that really were. Recall is the share
        of agent-written lines predicted as agent-written. Kind accuracy counts a prediction of{" "}
        <code>unknown</code> or <code>trivial</code> as wrong. Human as AI is the share of person-written
        lines predicted as agent-written. n/a means the scenario has no person-written lines to measure.
      </p>

      <H2 id="scenarios">Scenarios</H2>
      <ul>
        {benchDev.scenarios.map((s) => (
          <li key={s.id}>
            <strong>
              {s.id} {s.name}.
            </strong>{" "}
            {s.description}
          </li>
        ))}
      </ul>

      <H2 id="sensitivity">Without the coverage anchor</H2>
      <p>
        Each benchmark repository starts with an unrelated agent session five days before the main session.
        That session makes human files covered by a transcript. This table is the same development run with
        no anchor. Human files then predate all transcripts, so most of their lines are reported as{" "}
        <code>unknown</code>.
      </p>
      <SensitivityTable />

      <H2 id="token-rule">A rejected matching rule</H2>
      <p>
        A token-level rule was tried to catch short lines with one changed identifier, the cause of the S5
        recall gap. On held-out seeds it raised S5 recall from 90.8% to 94.5%. It also raised S5 human-as-AI
        from 0.70% to 2.80%, above its interval&apos;s upper bound of 2.19%, and it lowered S5 precision
        below its interval. Overall human-as-AI rose from 0.02% to 0.07%, above its upper bound. The rule
        failed the gate and was not shipped. Its results are in <code>bench/results.rejected-token-rule.json</code>.
      </p>

      <H2 id="real">Real Claude Code sessions</H2>
      <p>
        These ten tasks were run with the real Claude Code CLI, version {realClaudeVersion}, using model{" "}
        <code>{realModel}</code>. Ground truth comes from the files on disk, not from synthetic transcripts.
        Source: <code>bench/real/results.json</code>. All {realTaskCount} tasks scored.
      </p>
      <RealTable />
      <p>
        Overall, across {realOverall.lines.toLocaleString("en-US")} scored lines: precision{" "}
        {pct(realOverall.precision)} (95% interval {interval(realCi.precision)}), recall{" "}
        {pct(realOverall.recall)} ({interval(realCi.recall)}), human as AI {pct(realOverall.humanAsAI)} (
        {interval(realCi.humanAsAI)}). Kind accuracy is {pct(realOverall.kindAccuracy)} (
        {interval(realCi.kindAccuracy)}). Total agent cost was ${realTotals.costUsd.toFixed(3)}, over{" "}
        {realTotals.agentSeconds.toFixed(1)} seconds of agent time.
      </p>
      <p>
        <strong>Why kind accuracy is low here.</strong> The seed code in each task was committed before any
        transcript existed. By design, agentblame labels lines that predate the earliest transcript as{" "}
        <code>unknown</code>, not <code>human</code>, because it cannot rule out an agent session it has no
        record of. The ground truth for those seed lines is <code>human</code>, and kind accuracy counts{" "}
        <code>unknown</code> as wrong. Unknown is never counted as agent-written, so precision, recall and
        human-as-AI are not affected. Over the lines that agentblame did attribute, kind accuracy is{" "}
        {pct(realOverall.kindAccuracyAttributed)}.
      </p>
      <p>
        Each task is one session with a scripted human phase: 20% of agent lines get a renamed identifier or
        changed number, 5% are fully rewritten, a block of 3 to 6 lines is inserted, and one file is
        reformatted. The tasks are small (30 to 120 line seed files) and were written for this benchmark, so
        they are not a production sample.
      </p>

      <H2 id="method">Method</H2>
      <ul>
        <li>
          Each seed gets a fresh temporary git repository and transcript directory, both deleted afterward.
        </li>
        <li>
          Transcripts follow the format <code>src/sources/claude.js</code> reads: user prompts, the
          assistant&apos;s <code>tool_use</code> blocks for Edit, Write and Bash, and results with a
          structured diff. Scenario S4 has no structured diff, and S10 writes its file with a Bash heredoc.
        </li>
        <li>
          Ground truth: agent-written lines are <code>agent</code>. A light edit (one token changed) is{" "}
          <code>modified</code>. A full rewrite is <code>human</code>. Blank lines, lone braces,{" "}
          <code>else {"{"}</code> and <code>return;</code> are excluded.
        </li>
        <li>
          The benchmark calls the public API (<code>loadContext</code> and <code>attributeFile</code>) and
          compares each line&apos;s predicted kind with its truth.
        </li>
        <li>
          Bootstrap intervals resample seeds with replacement (1000 resamples, fixed PRNG seed), so they
          reproduce exactly.
        </li>
      </ul>

      <H2 id="limits">What the numbers do not show</H2>
      <ul>
        <li>
          <strong>The data is synthetic.</strong> Code lines come from templates and word lists, and the
          transcripts are written by the benchmark harness. Real code repeats idioms more often, so real
          results will differ.
        </li>
        <li>
          <strong>Human edits are simulated.</strong> Light edits change one token, and full rewrites replace
          lines with random ones. Real edits are usually larger and more mixed.
        </li>
        <li>
          <strong>One model name and one edit style.</strong> There are no subagents and no MultiEdit in the
          benchmark.
        </li>
        <li>
          <strong>Small samples.</strong> Each scenario has {devSeeds} seeds and 40 to 120 line files.
          Per-scenario intervals are wide.
        </li>
        <li>
          <strong>The anchor is a design choice.</strong> It makes pre-session human lines classifiable. The
          sensitivity table above shows the results without it.
        </li>
      </ul>

      <H2 id="cannot-see">What agentblame cannot see</H2>
      <ul>
        <li>Code pasted from a chat window is not tracked. There is no agent session on disk behind it.</li>
        <li>
          Transcripts must be on this machine. Sessions from other machines are visible only if a teammate
          shared them through git notes.
        </li>
        <li>A line that a person retypes exactly as the agent wrote it still counts as the agent&apos;s.</li>
        <li>
          Files written by programs an agent ran, such as a build step, a code generator or a migration tool,
          count as human, because no agent edit put those lines on disk.
        </li>
      </ul>

      <H2 id="reproduce">Reproduce</H2>
      <p>
        Each run rewrites its results file. The development run that produced these numbers took{" "}
        {devRuntime.toFixed(1)} seconds.
      </p>
      <CodeBlock lang="bash" code={reproduce} />

      <DocFooter slug="accuracy" />
    </>
  );
}
