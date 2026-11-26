import Link from "next/link";
import { NPM_URL, REPO_URL, DOCS } from "@/site.config";
import city from "@/data/city.json";
import { agentSharePercent, resolveTotals } from "@/lib/city";
import type { CityData } from "@/types/city";
import styles from "./SiteFooter.module.css";

export function SiteFooter() {
  const share = agentSharePercent(resolveTotals(city as CityData)).toFixed(1);
  return (
    <footer className={styles.footer}>
      <div className={`container ${styles.inner}`}>
        <nav aria-label="Footer" className={styles.links}>
          <Link href={DOCS}>Docs</Link>
          <Link href="/docs/accuracy">Accuracy</Link>
          <a href={REPO_URL}>GitHub</a>
          <a href={NPM_URL}>npm</a>
          <a href={`${REPO_URL}/blob/main/LICENSE`}>MIT license</a>
        </nav>
        <p>Built by AI agents. agentblame stats agrees: {share}%.</p>
      </div>
    </footer>
  );
}
