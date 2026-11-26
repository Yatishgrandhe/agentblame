import type { CityData, CityFile, CityTotals } from "@/types/city";

export const formatNumber = (n: number) => n.toLocaleString("en-US");

// Whole-number percentage of `part` within `total`.
export function pct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

// Uses city.json totals when present; otherwise sums the files so the page still reads.
export function resolveTotals(data: CityData): CityTotals {
  if (data.totals) return data.totals;
  const sum = (pick: (f: CityFile) => number) => data.files.reduce((acc, f) => acc + pick(f), 0);
  const agent = sum((f) => f.agent);
  const modified = sum((f) => f.modified);
  const human = sum((f) => f.human);
  const unknown = sum((f) => f.unknown);
  const attributable = sum((f) => f.lines);
  const agentShare = attributable > 0 ? (agent + modified) / attributable : 0;
  return { agent, modified, human, unknown, attributable, agentShare };
}

// Share of attributable lines that agents wrote (including agent-then-edited), as a percentage.
// city.json stores agentShare as a 0..1 fraction; fall back to the counts when it is absent.
export function agentSharePercent(totals: CityTotals): number {
  if (typeof totals.agentShare === "number") return totals.agentShare * 100;
  return totals.attributable > 0 ? ((totals.agent + totals.modified) / totals.attributable) * 100 : 0;
}

export function fileAgentPercent(file: CityFile): number {
  return pct(file.agent + file.modified, file.lines);
}

// 5 floats per file: [lines, agent, modified, human, unknown], as the Rust side expects.
export function buildData(files: CityFile[]): Float32Array {
  const data = new Float32Array(files.length * 5);
  files.forEach((f, i) => {
    data.set([f.lines, f.agent, f.modified, f.human, f.unknown], i * 5);
  });
  return data;
}
