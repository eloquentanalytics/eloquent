export type ItemStatus = "confirmed" | "pending" | "rejected" | "removed" | "duplicate";

export type PromptKind = "definition" | "discovery" | "dedup" | "removal";

export type DedupDecision = "unique" | "duplicate" | "ambiguous";

export type JudgeDecision = "accept" | "reject" | "escalate";

export type FeedbackVerdict = "positive" | "negative";

export type RunTrigger = "manual" | "scheduled";

export interface ListRecord {
  slug: string;
  title: string;
  activeDefinitionId: string | null;
  activeDiscoveryId: string | null;
  activeDedupId: string | null;
  activeRemovalId: string | null;
  confirmedCount: number;
  pendingCount: number;
  rejectedCount: number;
  totalCostUsd: number;
  lastRefreshedAt: Date | null;
  nextRefreshAt: Date | null;
  refreshIntervalHours: number | null;
  removalIntervalHours: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ItemRecord {
  id: string;
  slug: string;
  canonicalId: string;
  label: string;
  body: string | null;
  sourceUrl: string | null;
  status: ItemStatus;
  discoveredByModel: string | null;
  discoveryRunId: string | null;
  duplicateOf: string | null;
  /** §4.4 — set to now() by the removal sweep on every item it examines. NULL = never swept. */
  lastCheckedAt: Date | null;
  createdAt: Date;
}

export interface CandidateRecord {
  id: string;
  slug: string;
  runId: string;
  label: string;
  body: string | null;
  sourceUrl: string | null;
  discoveredByModel: string;
  normalizedKey: string;
  dedupDecision: DedupDecision | null;
  dedupMatchedItemId: string | null;
  dedupReasoning: string | null;
  judgeDecision: JudgeDecision | null;
  judgeYesCount: number;
  judgeNoCount: number;
  judgeAvgConfidence: number | null;
  promotedItemId: string | null;
  createdAt: Date;
}

export interface VoteRecord {
  id: string;
  candidateId: string;
  model: string;
  verdict: "yes" | "no" | "abstain";
  confidence: number;
  reasoning: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number | null;
  createdAt: Date;
}

export interface PromptRevisionRecord {
  id: string;
  slug: string;
  kind: PromptKind;
  prompt: string;
  promptHash: string;
  createdAt: Date;
}

export interface FeedbackEventRecord {
  id: string;
  slug: string;
  itemId: string;
  verdict: FeedbackVerdict;
  reason: string | null;
  previouslyConfirmed: boolean;
  createdAt: Date;
}

export interface RunRecord {
  id: string;
  slug: string;
  trigger: RunTrigger;
  startedAt: Date;
  completedAt: Date | null;
  discovered: number;
  deduped: number;
  judgedAccepted: number;
  judgedPending: number;
  judgedRejected: number;
  removed: number;
  costUsd: number;
  error: string | null;
}
