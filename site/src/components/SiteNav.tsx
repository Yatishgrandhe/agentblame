import Link from "next/link";
import { REPO_URL } from "@/site.config";
import btn from "./Button.module.css";
import { GithubMark } from "./GithubMark";
import styles from "./SiteNav.module.css";

export function SiteNav() {
  return (
    <header className={styles.header}>
      <div className={`container ${styles.inner}`}>
        <Link href="/" className={styles.wordmark}>
          agentblame
        </Link>
        <nav aria-label="Primary" className={styles.nav}>
          <Link href="/docs" className={styles.link}>
            Docs
          </Link>
          <Link href="/docs/accuracy" className={`${styles.link} ${styles.hideSmall}`}>
            Accuracy
          </Link>
          <Link href="/docs/changelog" className={`${styles.link} ${styles.hideSmall}`}>
            Changelog
          </Link>
          <a href={REPO_URL} className={`${styles.link} ${styles.icon}`} aria-label="agentblame on GitHub">
            <GithubMark size={16} />
            <span className={styles.hideSmall}>GitHub</span>
          </a>
          <a href="#install" className={`${btn.base} ${btn.filled} ${styles.install}`}>
            Install
          </a>
        </nav>
      </div>
    </header>
  );
}
