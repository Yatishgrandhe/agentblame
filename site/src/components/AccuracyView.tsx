import Link from "next/link";
import { formatNumber } from "@/lib/city";
import type { BenchData, BenchScore } from "@/types/city";
import styles from "./ProductFrame.module.css";

const fmt = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);

function Bar({ label, value }: { label: string; value: number | null }) {
  return (
    <div className={styles.bar2}>
      <span className={styles.barLabel}>{label}</span>
      <span className={styles.track} aria-hidden="true">
        <span className={styles.fill} style={{ width: `${Math.max(0, Math.min(1, value ?? 0)) * 100}%` }} />
      </span>
      <span className={`mono ${styles.val}`}>{fmt(value)}</span>
    </div>
  );
}

function Row({ name, id, score, bold }: { name: string; id?: string; score: BenchScore; bold?: boolean }) {
  return (
    <li className={bold ? styles.accOverall : styles.accRow}>
      <div className={styles.accName}>
        <span>{name}</span>
        {id ? <span className={`mono ${styles.accId}`}>{id}</span> : null}
      </div>
      <div className={styles.bars}>
        <Bar label="Precision" value={score.precision} />
        <Bar label="Recall" value={score.recall} />
      </div>
    </li>
  );
}

// Per-scenario precision and recall from bench.json. Higher is better.
export function AccuracyView({ bench }: { bench: BenchData }) {
  const totalLines = bench.overall.lines ?? bench.scenarios.reduce((sum, s) => sum + (s.lines ?? 0), 0);
  return (
    <div className={styles.acc}>
      <div>
        <h3 className={styles.accTitle}>Attribution accuracy</h3>
        <p className={styles.accSub}>
          <span>{formatNumber(totalLines)} lines</span>
          <span>{bench.scenarios.length} scenarios</span>
          <span>{bench.seeds} seeds</span>
          <span>higher is better</span>
        </p>
      </div>
      <ul className={styles.accList}>
        {bench.scenarios.map((s) => (
          <Row key={s.id} name={s.name} id={s.id} score={s} />
        ))}
        <Row name="Overall" score={bench.overall} bold />
        {bench.heldout?.overall ? <Row name="Held-out overall" score={bench.heldout.overall} bold /> : null}
      </ul>
      <p className={styles.accFoot}>
        Synthetic repos with known authorship. <Link href="/docs/accuracy">Reproduce: npm run bench</Link>
      </p>
    </div>
  );
}
