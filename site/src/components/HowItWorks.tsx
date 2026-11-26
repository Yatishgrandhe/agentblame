import styles from "./HowItWorks.module.css";

const steps = [
  {
    title: "Reads what landed on disk",
    body: "Claude Code records the patch every edit produced. agentblame uses those lines and skips edits that were rejected or failed.",
    snippet: "~/.claude/projects/**/*.jsonl",
  },
  {
    title: "Matches through formatters",
    body: "Indentation, quotes, trailing commas and whitespace are normalized, so prettier or black doesn't erase authorship.",
    snippet: `'x',  →  "x"`,
  },
  {
    title: "Checks the order in git",
    body: "If a line existed before the session, the agent doesn't get credit. Moves, squashes and renames keep their origin.",
    snippet: "git blame -w -M -C",
  },
];

export function HowItWorks() {
  return (
    <section id="how" className={styles.section} aria-labelledby="how-title">
      <div className="container">
        <h2 id="how-title">How it works</h2>
        <ol className={styles.steps}>
          {steps.map((step, i) => (
            <li key={step.title} className={styles.step}>
              <p className={`mono ${styles.num}`}>{i + 1}</p>
              <h3>{step.title}</h3>
              <p className={styles.body}>{step.body}</p>
              <p className={`mono ${styles.snippet}`}>{step.snippet}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
