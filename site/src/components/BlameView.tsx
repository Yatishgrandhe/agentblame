"use client";

import { useState } from "react";
import type { BlameKind, BlameRow, Labels } from "@/types/city";
import styles from "./ProductFrame.module.css";

const TAG: Record<BlameKind, { tag: string; label: string; gutter: string }> = {
  agent: { tag: "A", label: "Agent", gutter: styles.gutterAgent },
  modified: { tag: "A~", label: "Agent, then edited", gutter: styles.gutterModified },
  human: { tag: "H", label: "Human", gutter: styles.gutterHuman },
  unknown: { tag: "?", label: "Before transcripts", gutter: styles.gutterUnknown },
  trivial: { tag: "", label: "Trivial line, not counted", gutter: styles.gutterNone },
};

// Footer text for a row: its prompt when an agent wrote it, otherwise a plain explanation.
function footerFor(row: BlameRow): { label: string; text: string } {
  if (row.kind === "agent" || row.kind === "modified") {
    return {
      label: `Prompt · ${row.model ?? "unknown model"} · ${row.session ?? "no session"}`,
      text: row.prompt ?? "No prompt captured.",
    };
  }
  if (row.kind === "human") {
    return { label: "Prompt · none", text: "Written by a person. No agent session matched this line." };
  }
  if (row.kind === "unknown") {
    return { label: "Prompt · none", text: "Written before transcripts began. Unknown, not human." };
  }
  return { label: "Prompt · none", text: "Blank, brace or import line. Not counted." };
}

export function BlameView({ rows, labels }: { rows: BlameRow[]; labels: Labels }) {
  const [active, setActive] = useState(0);
  const row = rows[active];
  const foot = row ? footerFor(row) : null;

  return (
    <div className={styles.blame}>
      <p className={`mono ${styles.cmdLine}`}>$ {labels.blame}</p>
      <ol className={styles.rows} aria-label="Blame for each line of the window">
        {rows.map((r, i) => {
          const kind = TAG[r.kind];
          return (
            <li
              key={r.n}
              tabIndex={0}
              aria-current={i === active ? "true" : undefined}
              className={`${styles.row} ${i === active ? styles.rowActive : ""}`}
              onMouseEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
            >
              <span className={styles.ln}>{r.n}</span>
              <span className={styles.who}>
                <span className={`${styles.gutter} ${kind.gutter}`} aria-hidden="true" />
                <span className={styles.tag}>
                  {kind.tag}
                  <span className="sr-only"> {kind.label}</span>
                </span>
              </span>
              <span className={styles.bmodel}>{r.model ?? ""}</span>
              <span className={styles.bcode}>{r.text || " "}</span>
            </li>
          );
        })}
      </ol>
      {foot ? (
        <div className={styles.footer} aria-live="polite">
          <p className={`mono ${styles.footLabel}`}>{foot.label}</p>
          <p className={styles.footText}>{foot.text}</p>
        </div>
      ) : null}
    </div>
  );
}
