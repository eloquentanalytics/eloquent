export interface RunConfig {
  prompt: string;
  model: "sonnet" | "opus";
  maxIterations: number;
  port: number;
  cwd: string;
  runId: string;
  artifactsDir: string;
}

export interface Spec {
  raw: string;
  acceptanceCriteria: string[];
  testPlan: string[];
}

export interface EvalBug {
  severity: "critical" | "major" | "minor";
  description: string;
  location?: string;
}

export interface EvalReport {
  passed: boolean;
  iteration: number;
  raw: string;
  bugs: EvalBug[];
  suggestions: string[];
}

export interface AgentResult {
  output: string;
  costUsd: number;
  durationMs: number;
  numTurns: number;
  inputTokens: number;
  outputTokens: number;
}

export interface RunSummary {
  runId: string;
  prompt: string;
  model: string;
  iterations: number;
  passed: boolean;
  totalCostUsd: number;
  totalDurationMs: number;
  spec: string;
  evalReports: EvalReport[];
}

export const MODEL_IDS: Record<RunConfig["model"], string> = {
  sonnet: "claude-sonnet-4-20250514",
  opus: "claude-opus-4-20250514",
};
