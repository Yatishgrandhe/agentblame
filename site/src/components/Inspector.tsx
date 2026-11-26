import { fileAgentPercent, formatNumber, pct } from "@/lib/city";
import type { CityFile, FileDetail, PreviewKind, Role } from "@/types/city";
import styles from "./ProductFrame.module.css";

const ROLES: { field: Role; label: string; seg: string }[] = [
  { field: "agent", label: "Agent", seg: styles.segAgent },
  { field: "modified", label: "Agent, then edited", seg: styles.segModified },
  { field: "human", label: "Human", seg: styles.segHuman },
  { field: "unknown", label: "Before transcripts", seg: styles.segUnknown },
];

const KIND: Record<PreviewKind, { tag: string; label: string; gutter: string }> = {
  a: { tag: "A", label: "Agent", gutter: styles.gutterAgent },
  m: { tag: "A~", label: "Agent, then edited", gutter: styles.gutterModified },
  h: { tag: "H", label: "Human", gutter: styles.gutterHuman },
  u: { tag: "?", label: "Before transcripts", gutter: styles.gutterUnknown },
};

// Docked file inspector. Driven by the focused file in files.json.
export function Inspector({ file, detail }: { file: CityFile; detail: FileDetail | undefined }) {
  const parts = ROLES.map((role) => ({ ...role, n: file[role.field], share: pct(file[role.field], file.lines) }));
  return (
    <aside className={styles.inspector} aria-label="File inspector">
      <p className={`mono ${styles.path}`}>{file.path}</p>
      <p className={styles.meta}>
        {formatNumber(file.lines)} lines · {fileAgentPercent(file)}% agent-written
      </p>
      <div className={styles.stack} aria-hidden="true">
        {parts.map((p) => (
          <span key={p.field} className={`${styles.seg} ${p.seg}`} style={{ flexGrow: p.n }} />
        ))}
      </div>
      <ul className={styles.shares}>
        {parts.map((p) => (
          <li key={p.field} className={styles.share}>
            <span className={`${styles.swatch} ${p.seg}`} aria-hidden="true" />
            {p.label} {p.share}%
          </li>
        ))}
      </ul>
      <div className={styles.promptBlock}>
        <p className={styles.label}>Prompt</p>
        <blockquote className={styles.prompt}>
          {detail?.topPrompt ? detail.topPrompt : "No agent prompt"}
        </blockquote>
        {detail?.model ? <p className={styles.model}>Model: {detail.model}</p> : null}
      </div>
      {detail && detail.preview.length > 0 ? (
        <ol className={styles.preview} aria-label="First lines with attribution">
          {detail.preview.map((line) => {
            const kind = KIND[line.kind];
            return (
              <li key={line.n} className={styles.line}>
                <span className={`${styles.gutter} ${kind.gutter}`} aria-hidden="true" />
                <span className={styles.tag}>
                  {kind.tag}
                  <span className="sr-only"> {kind.label}</span>
                </span>
                <span className={styles.lineNo}>{line.n}</span>
                <span className={styles.code}>{line.text}</span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </aside>
  );
}
