import Link from "next/link";
import { renderMarkdown } from "@/lib/markdown";
import styles from "./ForTeams.module.css";

// The pull request comment is rendered from the real report that gen-data writes (src/data/pr.md).
export function ForTeams({ markdown }: { markdown: string }) {
  return (
    <section id="teams" className={styles.section} aria-labelledby="teams-title">
      <div className="container">
        <h2 id="teams-title" className={styles.title}>
          See it in every pull request.
        </h2>
        <div className={styles.grid}>
        <figure className={styles.card} aria-label="Example pull request comment from agentblame">
          <figcaption className={styles.head}>
            <span className={styles.avatar} aria-hidden="true" />
            <strong>agentblame</strong>
            <span className={styles.muted}>commented</span>
          </figcaption>
          <div className={styles.md}>{renderMarkdown(markdown)}</div>
        </figure>
        <div className={styles.text}>
          <h3>Provenance travels with the repo</h3>
          <p>
            agentblame notes saves attribution in git notes. The GitHub Action reads them and comments
            on each pull request. Prompts stay private unless you turn them on.
          </p>
          <pre className={`mono ${styles.yaml}`}>
            <code>{`- uses: Yatishgrandhe/agentblame/action@v0.1.1
  with:
    comment: true`}</code>
          </pre>
          <p>
            <Link href="/docs/teams">Set up the Action</Link>
          </p>
        </div>
        </div>
      </div>
    </section>
  );
}
