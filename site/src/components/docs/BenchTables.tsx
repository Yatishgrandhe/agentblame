import { benchDev, benchHeldout, benchReal, type BenchSplit, type Ci } from "./benchData";
import styles from "./docs.module.css";

// Source values are fractions. They are shown as percentages.
// humanAsAI gets two decimals, because the overall values are below 0.1%.
export function pct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined) return "n/a";
  return `${(v * 100).toFixed(digits)}%`;
}

export function interval(c: Ci | undefined | null, digits = 1): string | null {
  if (!c) return null;
  return `${(c[0] * 100).toFixed(digits)}% to ${(c[1] * 100).toFixed(digits)}%`;
}

function Metric({ value, range }: { value: string; range: string | null }) {
  return (
    <td className={styles.num}>
      {value}
      {range ? <span className={styles.ci}>{range}</span> : null}
    </td>
  );
}

// Per-scenario table with 95% intervals, for either split.
export function ScenarioTable({ split }: { split: BenchSplit }) {
  const o = split.overall;
  return (
    <div className={styles.tableWrap}>
      <table>
        <thead>
          <tr>
            <th scope="col">Scenario</th>
            <th scope="col" className={styles.num}>Lines</th>
            <th scope="col" className={styles.num}>Precision</th>
            <th scope="col" className={styles.num}>Recall</th>
            <th scope="col" className={styles.num}>Kind accuracy</th>
            <th scope="col" className={styles.num}>Human as AI</th>
          </tr>
        </thead>
        <tbody>
          {split.scenarios.map((s) => (
            <tr key={s.id}>
              <th scope="row">
                {s.id} {s.name}
              </th>
              <td className={styles.num}>{s.lines.toLocaleString("en-US")}</td>
              <Metric value={pct(s.precision)} range={interval(s.precisionCI)} />
              <Metric value={pct(s.recall)} range={interval(s.recallCI)} />
              <Metric value={pct(s.kindAccuracy)} range={interval(s.kindAccuracyCI)} />
              <Metric
                value={pct(s.humanAsAI, 2)}
                range={s.humanAsAI === null ? null : interval(s.humanAsAICI, 2)}
              />
            </tr>
          ))}
          <tr className="total">
            <th scope="row">Overall</th>
            <td className={styles.num}>{o.lines.toLocaleString("en-US")}</td>
            <Metric value={pct(o.precision)} range={interval(o.precisionCI)} />
            <Metric value={pct(o.recall)} range={interval(o.recallCI)} />
            <Metric value={pct(o.kindAccuracy)} range={interval(o.kindAccuracyCI)} />
            <Metric value={pct(o.humanAsAI, 2)} range={interval(o.humanAsAICI, 2)} />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function SensitivityTable() {
  const s = benchDev.sensitivity;
  return (
    <div className={styles.tableWrap}>
      <table>
        <thead>
          <tr>
            <th scope="col">Scenario</th>
            <th scope="col" className={styles.num}>Kind accuracy</th>
            <th scope="col" className={styles.num}>Human as AI</th>
            <th scope="col" className={styles.num}>Predicted unknown</th>
          </tr>
        </thead>
        <tbody>
          {s.scenarios.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                {row.id} {row.name}
              </th>
              <td className={styles.num}>{pct(row.kindAccuracy)}</td>
              <td className={styles.num}>{pct(row.humanAsAI, 2)}</td>
              <td className={styles.num}>{pct(row.unknownShare)}</td>
            </tr>
          ))}
          <tr className="total">
            <th scope="row">Overall</th>
            <td className={styles.num}>{pct(s.overall.kindAccuracy)}</td>
            <td className={styles.num}>{pct(s.overall.humanAsAI, 2)}</td>
            <td className={styles.num}>{pct(s.overall.unknownShare)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function RealTable() {
  return (
    <div className={styles.tableWrap}>
      <table>
        <thead>
          <tr>
            <th scope="col">Task</th>
            <th scope="col" className={styles.num}>Scored lines</th>
            <th scope="col" className={styles.num}>Precision</th>
            <th scope="col" className={styles.num}>Recall</th>
            <th scope="col" className={styles.num}>Human as AI</th>
            <th scope="col" className={styles.num}>Cost</th>
          </tr>
        </thead>
        <tbody>
          {benchReal.rows.map((r) => (
            <tr key={r.id}>
              <th scope="row">
                {r.title}
                <span className={styles.ci}>{r.id}</span>
              </th>
              <td className={styles.num}>{r.lines}</td>
              <td className={styles.num}>{pct(r.metrics.precision)}</td>
              <td className={styles.num}>{pct(r.metrics.recall)}</td>
              <td className={styles.num}>{pct(r.metrics.humanAsAI)}</td>
              <td className={styles.num}>${r.cost.toFixed(3)}</td>
            </tr>
          ))}
          <tr className="total">
            <th scope="row">All {benchReal.summary.overall.tasks} tasks</th>
            <td className={styles.num}>{benchReal.summary.overall.lines.toLocaleString("en-US")}</td>
            <Metric
              value={pct(benchReal.summary.overall.precision)}
              range={interval(benchReal.summary.ci.precision)}
            />
            <Metric value={pct(benchReal.summary.overall.recall)} range={interval(benchReal.summary.ci.recall)} />
            <Metric
              value={pct(benchReal.summary.overall.humanAsAI)}
              range={interval(benchReal.summary.ci.humanAsAI)}
            />
            <td className={styles.num}>${benchReal.summary.totals.costUsd.toFixed(3)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export const realTaskCount = benchReal.rows.length;
export const realTaskTotal = benchReal.tasksAvailable;
export const realModel = benchReal.model;
export const realClaudeVersion = benchReal.claudeVersion;
export const realOverall = benchReal.summary.overall;
export const realCi = benchReal.summary.ci;
export const realTotals = benchReal.summary.totals;
export const devSeeds = benchDev.seeds;
export const devLines = benchDev.overall.lines;
export const devScenarioCount = benchDev.scenarios.length;
export const devRuntime = benchDev.runtimeSeconds;
export const devGenerated = benchDev.generated;
export const heldoutOverall = benchHeldout.overall;
export const heldoutLines = benchHeldout.overall.lines;
export const heldoutScenarioCount = benchHeldout.scenarios.length;
