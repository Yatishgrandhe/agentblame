// Shapes of the generated data in src/data (written by scripts/gen-data.mjs).

export type CityFile = {
  path: string;
  lines: number;
  agent: number;
  modified: number;
  human: number;
  unknown: number;
};

export type CityTotals = {
  agent: number;
  modified: number;
  human: number;
  unknown: number;
  attributable: number;
  agentShare: number;
};

// city.json
export type CityData = {
  repo: string;
  sample?: boolean;
  files: CityFile[];
  totals?: CityTotals;
};

export type PreviewKind = "a" | "m" | "h" | "u";

export type PreviewLine = { n: number; kind: PreviewKind; text: string };

export type FileDetail = {
  topPrompt: string | null;
  model: string | null;
  preview: PreviewLine[];
};

// files.json
export type FilesIndex = { files: Record<string, FileDetail> };

// labels.json
export type Labels = { blame: string; why: string };

export type BlameKind = "agent" | "modified" | "human" | "unknown" | "trivial";

// blame.json: one row per line of the blame window.
export type BlameRow = {
  n: number;
  kind: BlameKind;
  model: string | null;
  session: string | null;
  prompt: string | null;
  text: string;
};

export type BenchScore = {
  lines: number | null;
  precision: number | null;
  recall: number | null;
  kindAccuracy: number | null;
  humanAsAI: number | null;
};

// bench.json
export type BenchData = {
  generated: string;
  seeds: number;
  scenarios: (BenchScore & { id: string; name: string; description: string })[];
  overall: BenchScore;
  heldout?: { overall?: BenchScore };
};

// Role order used by every stacked bar and legend on the page.
export type Role = "agent" | "modified" | "human" | "unknown";
