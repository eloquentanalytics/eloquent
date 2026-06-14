import type {
  CandidateRecord,
  DedupDecision,
  FeedbackEventRecord,
  FeedbackVerdict,
  ItemRecord,
  ItemStatus,
  JudgeDecision,
  ListRecord,
  PromptKind,
  PromptRevisionRecord,
  RunRecord,
  RunTrigger,
  VoteRecord,
} from "../types.js";

export interface CreateListInput {
  slug: string;
  title: string;
  definition: string;
  discovery: string;
  dedup: string;
  removal: string;
}

export interface UpdateListScheduleInput {
  refreshIntervalHours?: number | null;
  removalIntervalHours?: number | null;
  nextRefreshAt?: Date | null;
}

export interface ListListsInput {
  limit: number;
  offset: number;
}

export interface ListItemsInput {
  slug: string;
  status?: ItemStatus | "all";
  limit: number;
  offset: number;
  since?: Date;
}

export interface InsertItemInput {
  slug: string;
  canonicalId?: string;
  label: string;
  body?: string | null;
  sourceUrl?: string | null;
  status: ItemStatus;
  discoveredByModel?: string | null;
  discoveryRunId?: string | null;
  duplicateOf?: string | null;
}

export interface UpdateItemStatusOpts {
  duplicateOf?: string | null;
}

export interface InsertCandidateInput {
  slug: string;
  runId: string;
  label: string;
  body?: string | null;
  sourceUrl?: string | null;
  discoveredByModel: string;
  normalizedKey: string;
}

export interface InsertVoteInput {
  candidateId: string;
  model: string;
  verdict: "yes" | "no" | "abstain";
  confidence: number;
  reasoning?: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs?: number | null;
}

export interface InsertPromptRevisionInput {
  slug: string;
  kind: PromptKind;
  prompt: string;
  promptHash: string;
}

export interface InsertFeedbackInput {
  slug: string;
  itemId: string;
  verdict: FeedbackVerdict;
  reason?: string | null;
  previouslyConfirmed?: boolean;
}

export interface InsertRunInput {
  slug: string;
  trigger: RunTrigger;
}

export interface CompleteRunInput {
  discovered: number;
  deduped: number;
  judgedAccepted: number;
  judgedPending: number;
  judgedRejected: number;
  removed: number;
  costUsd: number;
  error?: string | null;
}

export interface ListRunsInput {
  limit: number;
  offset: number;
}

export interface FeedbackWithItem {
  event: FeedbackEventRecord;
  item: ItemRecord;
}

export interface ListStats {
  list_count: number;
  item_count: number;
  candidate_count: number;
  vote_count: number;
  total_cost_usd: number;
}

export type DedupPrefilterRow = Pick<ItemRecord, "id" | "label" | "sourceUrl">;

/**
 * Persistence boundary for the list service. The postgres implementation
 * runs tagged-template SQL; the in-memory implementation (in test/) lets
 * route handlers and pipeline driver be tested without spinning up a
 * database.
 */
export interface ListStore {
  // Lists
  getList(slug: string): Promise<ListRecord | null>;
  /**
   * Create a list AND seed its four prompt_revisions rows, pointing the
   * four `active_*_id` columns at the new revisions. All in one
   * transaction.
   */
  createList(input: CreateListInput): Promise<ListRecord>;
  /**
   * For each prompt kind provided, append a new prompt_revisions row
   * (hash-deduped via the unique index on (slug, kind, prompt_hash))
   * and repoint the matching `active_*_id` on lists.
   */
  updateListPrompts(
    slug: string,
    prompts: Partial<Record<PromptKind, string>>,
  ): Promise<ListRecord | null>;
  updateListSchedule(slug: string, input: UpdateListScheduleInput): Promise<ListRecord | null>;
  deleteList(slug: string): Promise<boolean>;
  listLists(input: ListListsInput): Promise<ListRecord[]>;

  // Items
  listItems(input: ListItemsInput): Promise<ItemRecord[]>;
  /**
   * Insert an item row and bump the parent list's denormalized counters
   * (confirmed_count, pending_count, rejected_count) in the same
   * transaction. If `canonicalId` is omitted, a new uuid is generated;
   * status transitions on an existing entity should pass the prior row's
   * canonical_id.
   */
  insertItem(input: InsertItemInput): Promise<ItemRecord>;
  getItem(slug: string, id: string): Promise<ItemRecord | null>;
  /**
   * Append-only status change: inserts a new items row with the same
   * canonical_id and the new status. Counters move accordingly.
   */
  updateItemStatus(
    slug: string,
    id: string,
    status: ItemStatus,
    opts?: UpdateItemStatusOpts,
  ): Promise<ItemRecord | null>;
  /**
   * Newest confirmed items per canonical_id for the dedup prefilter.
   * Returns just the fields the prefilter needs to recompute normalized
   * keys and surface source URLs.
   */
  listConfirmedForDedup(slug: string, limit: number): Promise<DedupPrefilterRow[]>;

  // Candidates
  insertCandidate(input: InsertCandidateInput): Promise<CandidateRecord>;
  updateCandidateDedup(
    id: string,
    decision: DedupDecision,
    matchedItemId: string | null,
    reasoning: string | null,
  ): Promise<CandidateRecord | null>;
  updateCandidateJudgment(
    id: string,
    decision: JudgeDecision,
    yesCount: number,
    noCount: number,
    avgConfidence: number | null,
    promotedItemId: string | null,
  ): Promise<CandidateRecord | null>;
  listCandidatesByRun(runId: string): Promise<CandidateRecord[]>;
  getCandidate(id: string): Promise<CandidateRecord | null>;

  // Votes
  insertVote(input: InsertVoteInput): Promise<VoteRecord>;
  listVotesByCandidate(candidateId: string): Promise<VoteRecord[]>;

  // Prompt revisions
  /**
   * Append a prompt revision, unless one with the same (slug, kind,
   * prompt_hash) already exists — then return that row. The unique
   * index on (slug, kind, prompt_hash) is the belt-and-suspenders for
   * races.
   */
  insertPromptRevision(input: InsertPromptRevisionInput): Promise<PromptRevisionRecord>;
  listPromptRevisions(slug: string): Promise<PromptRevisionRecord[]>;
  getPromptRevision(id: string): Promise<PromptRevisionRecord | null>;
  /**
   * Joins lists.active_*_id → prompt_revisions for each of the four
   * prompt kinds. Returns null per kind if the active id is unset or
   * the revision row is missing.
   */
  getActivePrompts(slug: string): Promise<Record<PromptKind, string | null>>;

  // Feedback
  insertFeedback(input: InsertFeedbackInput): Promise<FeedbackEventRecord>;
  /**
   * Most recent feedback events of the given verdict, paired with the
   * item they reference. Drives the few-shot example assembler.
   */
  listRecentFeedback(
    slug: string,
    verdict: FeedbackVerdict,
    limit: number,
  ): Promise<FeedbackWithItem[]>;
  /** Delete feedback events for a slug older than `before`. Returns the number deleted (SPEC §5.3). */
  purgeFeedbackBefore(slug: string, before: Date): Promise<number>;

  // Runs
  insertRun(input: InsertRunInput): Promise<RunRecord>;
  /**
   * Finalize a run row: write the aggregate counters, cost, optional
   * terminal error, and set completed_at. Also bumps the parent list's
   * total_cost_usd and last_refreshed_at.
   */
  completeRun(id: string, input: CompleteRunInput): Promise<RunRecord | null>;
  listRuns(slug: string, input: ListRunsInput): Promise<RunRecord[]>;
  getRun(id: string): Promise<RunRecord | null>;

  // Scheduler
  findDueLists(now: Date, limit: number): Promise<ListRecord[]>;
  /**
   * Push the list's `next_refresh_at` forward by its
   * `refresh_interval_hours`. Used when the scheduler decides not to
   * dispatch a run (e.g. cost ceiling reached) but still needs to keep
   * the list off the due queue.
   */
  bumpNextRefresh(slug: string, now: Date): Promise<void>;

  // Stats
  getStats(): Promise<ListStats>;

  // Removal sweep helper
  /**
   * Least-recently-checked confirmed items, deduped by canonical_id —
   * the candidate set for the removal sweep. Orders by
   * `last_checked_at ASC NULLS FIRST` (never-checked items first, then
   * oldest-checked) so all confirmed items rotate through across
   * successive sweeps. Capped by `limit` (§4.4).
   */
  listConfirmedForRemovalSweep(slug: string, limit: number): Promise<ItemRecord[]>;

  /**
   * Stamp `last_checked_at = now` on the given item row ids so they
   * move to the back of the removal sweep rotation queue (§4.4). Called
   * after each sweep finishes examining its batch — covers both items
   * that were removed and items that were retained.
   */
  stampRemovalSweepChecked(slug: string, itemIds: string[], now: Date): Promise<void>;

  /**
   * Most-recent judge-rejected candidates for `slug`, de-duplicated by
   * label, newest-first, capped at `limit` (typically 10). For each
   * candidate, `reason` is the `reasoning` text from the
   * highest-confidence `verdict='no'` vote in `votes`; falls back to any
   * vote with non-null reasoning, then to an empty string.
   *
   * Source: `candidates.judge_decision = 'reject'`. Do NOT use
   * `items.status = 'rejected'` — that is the user-feedback path and
   * does not carry judge vote reasoning.
   */
  listRecentRejectedCandidates(
    slug: string,
    limit: number,
  ): Promise<{ label: string; reason: string }[]>;
}
