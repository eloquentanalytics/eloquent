import { nanoid } from "nanoid";
import { db, epInputs, epResults } from "../db.js";
import { eq } from "drizzle-orm";
import { runPoll } from "./dial/evaluate.js";
import { config } from "../config.js";
import { accountClient } from "./auth-instances.js";
import { getTheme } from "./dial/themes.js";
import { resolvePollPreset, type PresetProposer } from "./dial/presets.js";
import { selectModelsForPoll, selectModelsForPreset } from "./model-selector.js";
import { log } from "./logger.js";

// Per-user mutex to prevent TOCTOU race on balance checks
const userLocks = new Map<string, Promise<void>>();

export function acquireUserLock(userId: string): { release: () => void; ready: Promise<void> } {
  const previous = userLocks.get(userId) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  userLocks.set(userId, current);
  return { release, ready: previous };
}

/** Release a lock and clean up if it's still the active one. */
export function releaseUserLock(userId: string, lock: Promise<void> | undefined, release: (() => void) | undefined): void {
  release?.();
  if (lock && userLocks.get(userId) === lock) {
    userLocks.delete(userId);
  }
}

export interface PollServiceInput {
  userId: string;
  email: string;
  question: string;
  options: string[];
  pollType?: string;
  preset?: string;
  confidenceThreshold?: number;
  maxCostUsd?: number;
  surface: string;
  proposerOverride?: PresetProposer[];
  theme?: string;
  modelSelectionHint?: string;  // NEW: Optional hint for intelligent model selection
  visibility?: string;
  resultId?: string;  // When provided (async mode), UPDATE existing epResults row instead of INSERT
  /**
   * Hono request ID for log correlation. Pass `c.get('requestId')` from route
   * handlers; cron / background callers can omit. Surfaces in domain-event
   * log lines as `request_id` so journald can join the poll lifecycle to the
   * `http_request` line that triggered it.
   */
  requestId?: string;
}

export interface PollServiceResult {
  pollId: string;
  status: string;
  outcome: string;
  question: string;
  options: string[];
  pollType: string;
  winningOption: string | null;
  isTie: boolean;
  confidenceThreshold: number;
  maxCostUsd: number;
  earlyTerminated: boolean;
  terminationReason: string | null;
  modelsSkipped: number;
  tally: Record<string, number>;
  votes: Array<{
    model_id: string;
    success: boolean;
    chosen_option: string | null;
    transition: string;
    latency_ms: number;
    estimated_cost: number;
    error: string | null;
  }>;
  timing: { gather_ms: number; total_ms: number };
  costs: { total_estimated_cost: number };
  modelsRequested: number;
  modelsSucceeded: number;
  modelsFailed: number;
}

export async function executePoll(input: PollServiceInput): Promise<PollServiceResult> {
  const {
    userId,
    email,
    question,
    options,
    surface,
    pollType: rawPollType,
    preset,
    confidenceThreshold: rawConfidence,
    maxCostUsd: rawMaxCost,
    proposerOverride,
    theme,
    modelSelectionHint,
    visibility,
    requestId,
  } = input;

  const startedAt = Date.now();
  const pollType = rawPollType || "fptp";
  const confidenceThreshold = rawConfidence ?? 0.95;
  const maxCostUsd = rawMaxCost ?? 1.0;
  const effectivePreset = resolvePollPreset(preset, modelSelectionHint);

  const isFree = theme != null && getTheme(theme).billing.free;

  // Skip per-user lock for free polls (anonymous user shared across requests)
  let releaseFn: (() => void) | undefined;
  let currentLock: Promise<void> | undefined;
  if (!isFree) {
    const lock = acquireUserLock(userId);
    releaseFn = lock.release;
    // Store the promise so releaseUserLock can match it
    currentLock = userLocks.get(userId);

    try {
      await lock.ready;
    } catch {
      // Previous request failed - continue anyway
    }
  }

  try {
    // Skip billing for free themes and test mode. When metered, bill against
    // specialist_id (auth.md §6.2 / §9 change 6 — never stripe_customer_id).
    let billable = false;
    const reqCtx = requestId ? { requestId } : undefined;
    if (!isFree && !config.E2E_TEST_MODE) {
      await accountClient.ensureCustomer({ specialistId: userId, email }, reqCtx);
      const balance = await accountClient.getBalance(userId, reqCtx) as {
        balance_cents: number;
        usage_cents: number;
      };
      const effectiveBalance = balance.balance_cents - balance.usage_cents;
      if (effectiveBalance <= 0) {
        throw new InsufficientBalanceError();
      }
      billable = true;
    }

    // NEW: Intelligent model selection
    // If proposerOverride is provided, use it directly (backward compat)
    // Otherwise, use intelligent model selection based on question + hint
    let finalProposers = proposerOverride;
    if (!finalProposers) {
      let selectedModelIds: string[];

      if (effectivePreset) {
        // Use preset-based selection (maps to tags/criteria)
        selectedModelIds = await selectModelsForPreset(effectivePreset);
      } else {
        // Use LLM-based intelligent selection
        selectedModelIds = await selectModelsForPoll(question, options, modelSelectionHint);
      }

      // Convert model IDs to PresetProposer format
      // specialist IDs are derived from model aliases for readability
      finalProposers = selectedModelIds.map((modelId) => {
        // Extract readable name from model ID
        // e.g., "direct_anthropic::anthropic::anthropic::claude-sonnet-4-5-20250929" → "claude-sonnet-4-5"
        const parts = modelId.split("::");
        const snapshotId = parts[parts.length - 1] || modelId;
        const specialistId = snapshotId.replace(/-\d{8}$/, "").slice(0, 30); // Remove date suffix, limit length

        return {
          specialistId,
          modelId,
        };
      });
    }

    // Pick a representative model id for the `poll_created` log. The full
    // proposer list can be large; one identifier is enough for journald
    // correlation. Falls back to "auto" when intelligent selection runs.
    const primaryModel = finalProposers[0]?.modelId ?? "auto";

    log.info(
      {
        poll_id: input.resultId ?? null,
        specialist_id: userId,
        question_len: question.length,
        model: primaryModel,
        ...(requestId ? { request_id: requestId } : {}),
      },
      "poll_created",
    );

    log.info(
      {
        poll_id: input.resultId ?? null,
        specialist_id: userId,
        ...(requestId ? { request_id: requestId } : {}),
      },
      "poll_run_started",
    );

    let pollResult: Awaited<ReturnType<typeof runPoll>>;
    try {
      pollResult = await runPoll(question, options, pollType, effectivePreset, confidenceThreshold, maxCostUsd, finalProposers, theme);
    } catch (err) {
      log.error(
        {
          err,
          poll_id: input.resultId ?? null,
          specialist_id: userId,
          latency_ms: Date.now() - startedAt,
          ...(requestId ? { request_id: requestId } : {}),
        },
        "poll_run_failed",
      );
      throw err;
    }

    // Determine result ID: reuse existing (async mode) or generate new (sync mode)
    let resultId: string;

    if (input.resultId) {
      // Async mode: UPDATE the placeholder row created by the route
      resultId = input.resultId;
      await db
        .update(epResults)
        .set({
          gateId: pollResult.gateId,
          dialSessionId: pollResult.dialSessionId,
          status: pollResult.status,
          winningOption: pollResult.tally.winning_option,
          isTie: pollResult.tally.is_tie,
          tally: pollResult.tally.tally,
          votes: pollResult.votes,
          totalCostUsd: String(pollResult.costs.total_estimated_cost),
          modelsRequested: pollResult.models_requested,
          modelsSucceeded: pollResult.models_succeeded,
          modelsFailed: pollResult.models_failed,
          modelsSkipped: pollResult.models_skipped,
          earlyTerminated: pollResult.early_terminated,
          terminationReason: pollResult.termination_reason,
          confidenceThreshold: String(pollResult.confidence_threshold),
          maxCostUsd: String(pollResult.max_cost_usd),
          gatherMs: pollResult.timing.gather_ms,
          totalMs: pollResult.timing.total_ms,
        })
        .where(eq(epResults.resultId, resultId));
    } else {
      // Sync mode: generate ID and INSERT (existing behavior)
      const hex = nanoid(6);
      const today = new Date().toISOString().slice(0, 10);
      resultId = `EP-${today}-${hex}`;

      const [dbInput] = await db.insert(epInputs).values({
        userId,
        prompt: question,
        options,
        pollType,
        modelPreset: effectivePreset ?? null,
        confidenceThreshold: String(confidenceThreshold),
        maxCostUsd: String(maxCostUsd),
        surface,
      }).returning();

      await db.insert(epResults).values({
        resultId,
        userId,
        inputId: dbInput.id,
        gateId: pollResult.gateId,
        dialSessionId: pollResult.dialSessionId,
        status: pollResult.status,
        pollType,
        winningOption: pollResult.tally.winning_option,
        isTie: pollResult.tally.is_tie,
        tally: pollResult.tally.tally,
        votes: pollResult.votes,
        totalCostUsd: String(pollResult.costs.total_estimated_cost),
        modelsRequested: pollResult.models_requested,
        modelsSucceeded: pollResult.models_succeeded,
        modelsFailed: pollResult.models_failed,
        modelsSkipped: pollResult.models_skipped,
        earlyTerminated: pollResult.early_terminated,
        terminationReason: pollResult.termination_reason,
        confidenceThreshold: String(pollResult.confidence_threshold),
        maxCostUsd: String(pollResult.max_cost_usd),
        gatherMs: pollResult.timing.gather_ms,
        totalMs: pollResult.timing.total_ms,
        surface,
        visibility: visibility || "private",
      });
    }

    // Send Stripe Meter Event (fire-and-forget; reconciliation cron retries on failure)
    if (billable) {
      const costMills = Math.ceil(pollResult.costs.total_estimated_cost * 10000);
      const meterIdentifier = `ep-${resultId}`;
      try {
        await accountClient.meterBilling({ specialistId: userId, costMills, identifier: meterIdentifier }, reqCtx);
        await db
          .update(epResults)
          .set({ meterEventIdentifier: meterIdentifier })
          .where(eq(epResults.resultId, resultId));
        log.info(
          {
            poll_id: resultId,
            units: costMills,
            specialist_id: userId,
            ...(requestId ? { request_id: requestId } : {}),
          },
          "meter_event_sent",
        );
      } catch (err) {
        log.warn(
          {
            err,
            poll_id: resultId,
            ...(requestId ? { request_id: requestId } : {}),
          },
          "meter_event_retry_queued",
        );
      }
    }

    log.info(
      {
        poll_id: resultId,
        specialist_id: userId,
        latency_ms: Date.now() - startedAt,
        tokens_used: null,
        result_size: pollResult.votes.length,
        ...(requestId ? { request_id: requestId } : {}),
      },
      "poll_run_completed",
    );

    return {
      pollId: resultId,
      status: pollResult.status,
      outcome: pollResult.outcome,
      question,
      options,
      pollType,
      winningOption: pollResult.tally.winning_option,
      isTie: pollResult.tally.is_tie,
      confidenceThreshold: pollResult.confidence_threshold,
      maxCostUsd: pollResult.max_cost_usd,
      earlyTerminated: pollResult.early_terminated,
      terminationReason: pollResult.termination_reason,
      modelsSkipped: pollResult.models_skipped,
      tally: pollResult.tally.tally,
      votes: pollResult.votes,
      timing: pollResult.timing,
      costs: pollResult.costs,
      modelsRequested: pollResult.models_requested,
      modelsSucceeded: pollResult.models_succeeded,
      modelsFailed: pollResult.models_failed,
    };
  } finally {
    releaseUserLock(userId, currentLock, releaseFn);
  }
}

export class InsufficientBalanceError extends Error {
  constructor() {
    super("Insufficient balance. Please add funds.");
    this.name = "InsufficientBalanceError";
  }
}
