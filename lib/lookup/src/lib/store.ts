import type { Assessment, AssessmentSource, KeyRecord, PromptRecord } from "../types.js";

export interface CreateKeyInput {
  key: string;
  halflifeHours?: number | null;
  refreshIntervalHours?: number | null;
}

export interface UpdateKeyInput {
  halflifeHours?: number | null;
  refreshIntervalHours?: number | null;
}

export interface InsertAssessmentInput {
  key: string;
  value: string;
  confidence: number;
  source: AssessmentSource;
  model?: string | null;
  prompt?: string | null;
  promptHash?: string | null;
  reasoning?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  latencyMs?: number | null;
  isOutlier?: boolean;
  assessedAt?: Date;
}

export interface ListKeysInput {
  prefix?: string;
  stale?: boolean;
  limit: number;
  offset: number;
}

export interface ListHistoryInput {
  key: string;
  limit: number;
  offset: number;
}

/**
 * Persistence boundary for the lookup service. The postgres implementation
 * runs tagged-template SQL; the in-memory implementation (in test/) lets
 * route handlers be tested without spinning up a database.
 */
export interface KeyStore {
  getKey(key: string): Promise<KeyRecord | null>;
  upsertKey(input: CreateKeyInput): Promise<KeyRecord>;
  updateKey(key: string, input: UpdateKeyInput): Promise<KeyRecord | null>;
  deleteKey(key: string): Promise<boolean>;
  listKeys(input: ListKeysInput): Promise<KeyRecord[]>;

  listAssessments(input: ListHistoryInput): Promise<Assessment[]>;
  /**
   * Insert an assessment and bump the parent key's denormalized counters
   * (assessment_count, total_cost_usd, last_assessed_at, next_refresh_at)
   * in the same transaction.
   */
  insertAssessment(input: InsertAssessmentInput): Promise<Assessment>;
  flagAssessmentOutlier(key: string, id: string, isOutlier: boolean): Promise<Assessment | null>;

  listPrompts(key: string): Promise<PromptRecord[]>;
  latestPrompt(key: string): Promise<PromptRecord | null>;

  /**
   * Find keys whose `next_refresh_at` has passed. Used by the refresh
   * scheduler. Each returned entry includes the latest prompt for the
   * key (or null if none exists) so the scheduler can decide whether
   * to dispatch an LLM call or skip.
   */
  findDueKeys(now: Date, limit: number): Promise<Array<{ key: string; latestPrompt: string | null }>>;

  /**
   * Push `next_refresh_at` forward by `refresh_interval_hours` without
   * recording an assessment. Used by the scheduler to avoid re-selecting
   * a key on every tick when it has no prompt history to LLM-assess
   * with.
   */
  bumpNextRefreshSkipped(key: string, now: Date): Promise<void>;

  /** Aggregate counts for `/api/admin/stats`. */
  getStats(now: Date): Promise<{
    key_count: number;
    assessment_count: number;
    total_cost_usd: number;
    stale_key_count: number;
    sources: { llm: number; manual: number; import: number };
  }>;
  /**
   * Append a prompt to the key's prompt history, unless its hash matches
   * the most recent prompt (then it's a no-op and the existing row is
   * returned). The unique index on (key, prompt_hash) is the
   * belt-and-suspenders for races.
   */
  recordPrompt(key: string, prompt: string, promptHash: string): Promise<PromptRecord>;
}
