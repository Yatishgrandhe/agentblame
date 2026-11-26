import Link from "next/link";
import { CopyButton } from "@/components/CopyButton";
import styles from "./Install.module.css";

const commands = [
  { command: "npx agentblame src/app.ts", description: "Blame a file." },
  { command: "npx agentblame why src/app.ts:42", description: "The prompt behind one line." },
  { command: "npx agentblame stats", description: "Totals and top prompts for the repo." },
  { command: "npx agentblame map -o provenance.html", description: "An HTML map you can open in any browser." },
  { command: "npx agentblame notes", description: "Save attribution to git notes." },
  { command: "npx agentblame pr", description: "Attribution for the lines a pull request adds." },
];

export function Install() {
  return (
    <section id="install" className={styles.section} aria-labelledby="install-title">
      <div className="container">
        <h2 id="install-title">Run it on your repo.</h2>
        <ul className={styles.list}>
          {commands.map((item) => (
            <li key={item.command} className={styles.row}>
              <code className={`mono ${styles.command}`}>{item.command}</code>
              <span className={styles.description}>{item.description}</span>
              <CopyButton text={item.command} label="Copy" copiedLabel="Copied" ariaLabel={`Copy ${item.command}`} />
            </li>
          ))}
        </ul>
        <p className={styles.more}>
          <Link href="/docs">Read the docs</Link>
        </p>
      </div>
    </section>
  );
}
