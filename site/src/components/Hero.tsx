import Link from "next/link";
import { DOCS, REPO_URL } from "@/site.config";
import type { BlameRow } from "@/types/city";
import btn from "./Button.module.css";
import { GithubMark } from "./GithubMark";
import { HeroBlame } from "./HeroBlame";
import { InstallBlock } from "./InstallBlock";
import styles from "./Hero.module.css";

export function Hero({ rows }: { rows: BlameRow[] }) {
  return (
    <section className={styles.hero} aria-label="Introduction">
      <div className="container">
        <div className={styles.layout}>
          <div className={styles.text}>
            <p className={styles.release}>
              <Link href="/docs/changelog">v0.1, open source under MIT</Link>
            </p>
            <h1>
              git blame for <span className={styles.nowrap}>AI-written</span> code.
            </h1>
            <p className={styles.sub}>See which agent session wrote each line, and the prompt behind it.</p>
            <InstallBlock id="install-hero" />
            <div className={styles.buttons}>
              <Link href={DOCS} className={`${btn.base} ${btn.filled}`}>
                Quickstart
              </Link>
              <a href={REPO_URL} className={`${btn.base} ${btn.outline}`}>
                <GithubMark />
                GitHub
              </a>
            </div>
            <ul className={styles.facts}>
              <li>Reads Claude Code and Codex logs locally</li>
              <li>Zero dependencies</li>
              <li>Node 20+</li>
            </ul>
          </div>
          <HeroBlame rows={rows} />
        </div>
      </div>
    </section>
  );
}
