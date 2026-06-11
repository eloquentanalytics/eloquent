export type AssessmentSource = "llm" | "manual" | "import";

export interface Assessment {
  id: string;
  key: string;
  value: string;
  confidence: number;
  source: AssessmentSource;
  model: string | null;
  prompt: string | null;
  promptHash: string | null;
  reasoning: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number | null;
  isOutlier: boolean;
  assessedAt: Date;
  createdAt: Date;
}

export interface KeyRecord {
  key: string;
  assessmentCount: number;
  totalCostUsd: number;
  halflifeHours: number | null;
  lastAssessedAt: Date | null;
  nextRefreshAt: Date | null;
  refreshIntervalHours: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PromptRecord {
  id: string;
  key: string;
  prompt: string;
  promptHash: string;
  createdAt: Date;
}
