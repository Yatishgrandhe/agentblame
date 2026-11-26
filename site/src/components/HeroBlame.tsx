import type { BlameKind, BlameRow } from "@/types/city";
import styles from "./HeroBlame.module.css";

// Static excerpt of real blame output for the hero. Rows are not interactive.
const TAG: Record<Exclude<BlameKind, "trivial">, { tag: string; gutter: string }> = {
  agent: { tag: "A", gutter: styles.gutterAgent },
  modified: { tag: "A~", gutter: styles.gutterModified },
  human: { tag: "H", gutter: styles.gutterHuman },
  unknown: { tag: "?", gutter: styles.gutterUnknown },
};

export function HeroBlame({ rows }: { rows: BlameRow[] }) {
  const visible = rows.filter((r) => r.kind !== "trivial").slice(0, 12);

  return (
    <figure className={styles.box} aria-label="Example blame output">
      <p className={styles.header}>$ npx agentblame src/attribute.js</p>
      <ol className={styles.rows}>
        {visible.map((r) => {
          const kind = TAG[r.kind as Exclude<BlameKind, "trivial">];
          return (
            <li key={r.n} className={styles.row}>
              <span className={styles.ln}>{r.n}</span>
              <span className={`${styles.gutter} ${kind.gutter}`} aria-hidden="true" />
              <span className={styles.tag}>{kind.tag}</span>
              <span className={styles.model}>{r.model ?? ""}</span>
              <span className={styles.code}>{r.text || " "}</span>
            </li>
          );
        })}
      </ol>
      <figcaption className={styles.caption}>
        Real output from this repository. Prompts from the maintainer&apos;s own sessions are hidden here.
      </figcaption>
    </figure>
  );
}
