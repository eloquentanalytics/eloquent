import { db, epResults, epInputs } from "../db.js";
import { eq } from "drizzle-orm";
import { runPoll } from "./dial/evaluate.js";
import { tallyVotes } from "./dial/tally.js";
import { config } from "../config.js";
import { accountClient } from "./auth-instances.js";
import { acquireUserLock, releaseUserLock, InsufficientBalanceError } from "./poll-service.js";
import { log } from "./logger.js";
import type { PresetProposer } from "./dial/presets.js";
import { selectModelsForPoll, selectModelsForPreset } from "./model-selector.js";
import type { VoteResult } from "./dial/evaluate.js";

export class PollNotFoundError extends Error {
  constructor(resultId: string) {
    super(`Poll not found: ${resultId}`);
    this.name = "PollNotFoundError";
  }
}

export class PollNotOwnedError extends Error {
  constructor() {
    super("You do not own this poll");
    this.name = "PollNotOwnedError";
  }
}

export class NoNewModelsError extends Error {
  constructor() {
    super("All specified models have already voted on this poll");
    this.name = "NoNewModelsError";
  }
}

export class RetryFailedModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryFailedModelError";
  }
}

export interface ContinuePollInput {
  userId: string;
  email: string;
  resultId: string;
  modelIds?: string[];
  preset?: string;
  modelSelectionHint?: string;
  maxCostUsd?: number;
  retryModelIds?: string[];
  /**
   * Hono request ID for log correlation. Pass `c.get('requestId')` from route
   * handlers; background callers can omit.
   */
  requestId?: string;
}

export interface ContinuePollResult {
  pollId: string;
  status: string;
  continuation: {
    new_models: number;
    new_succeeded: number;
    new_failed: number;
    new_cost_usd: number;
    new_votes: VoteResult[];
  };
  winning_option: string | null;
  is_tie: boolean;
  tally: Record<string, number>;
  total_models_succeeded: number;
  total_cost_usd: number;
}

export async function continuePoll(input: ContinuePollInput): Promise<ContinuePollResult> {
  const { userId, email, resultId, modelIds, preset, modelSelectionHint, maxCostUsd, retryModelIds, requestId } = input;

  // 1. Load existing poll result
  const [existingResult] = await db
    .select()
    .from(epResults)
    .where(eq(epResults.resultId, resultId))
    .limit(1);

  if (!existingResult) {
    throw new PollNotFoundError(resultId);
  }

  // 2. Verify ownership
  if (existingResult.userId !== userId) {
    throw new PollNotOwnedError();
  }

  // 3. Load input to get question, options, pollType
  const [existingInput] = await db
    .select()
    .from(epInputs)
    .where(eq(epInputs.id, existingResult.inputId))
    .limit(1);

  const question = existingInput.prompt;
  const options = existingInput.options as string[];
  const pollType = existingResult.pollType;

  // 4. Extract already-voted model IDs (exclude retried models)
  const existingVotes = existingResult.votes as VoteResult[];
  const retrySet = new Set(retryModelIds || []);

  // Validate retry models
  if (retrySet.size > 0) {
    const existingVoteMap = new Map(existingVotes.map((v) => [v.model_id, v]));
    for (const retryId of retrySet) {
      const vote = existingVoteMap.get(retryId);
      if (!vote) {
        throw new RetryFailedModelError(`Model "${retryId}" is not in existing votes`);
      }
      if (vote.success) {
        throw new RetryFailedModelError(`Model "${retryId}" succeeded — only failed models can be retried`);
      }
    }
  }

  const alreadyVotedIds = new Set(
    existingVotes
      .filter((v) => !retrySet.has(v.model_id))
      .map((v) => v.model_id),
  );

  // 5. Determine new model roster
  let newModelIds: string[];

  if (modelIds && modelIds.length > 0) {
    // Explicit model IDs — filter out already-voted
    newModelIds = modelIds.filter((id) => !alreadyVotedIds.has(id));
  } else if (preset) {
    const selected = await selectModelsForPreset(preset);
    newModelIds = selected.filter((id) => !alreadyVotedIds.has(id));
  } else if (modelSelectionHint) {
    const selected = await selectModelsForPoll(question, options, modelSelectionHint);
    newModelIds = selected.filter((id) => !alreadyVotedIds.has(id));
  } else {
    // Caller should validate at least one method is provided; this is a safeguard
    throw new Error("At least one of model_ids, preset, or model_selection_hint is required");
  }

  if (newModelIds.length === 0) {
    throw new NoNewModelsError();
  }

  // 6. Build PresetProposer[] from new model IDs (same pattern as poll-service.ts)
  const proposers: PresetProposer[] = newModelIds.map((modelId) => {
    const parts = modelId.split("::");
    const snapshotId = parts[parts.length - 1] || modelId;
    const specialistId = snapshotId.replace(/-\d{8}$/, "").slice(0, 30);
    return { specialistId, modelId };
  });

  // 7. Per-user mutex lock
  const lock = acquireUserLock(userId);
  const currentLock = undefined; // We don't need the map ref for cleanup; use release directly
  let releaseFn: (() => void) | undefined = lock.release;

  try {
    await lock.ready;
  } catch {
    // Previous request failed - continue anyway
  }

  const reqCtx = requestId ? { requestId } : undefined;

  try {
    // 8. Balance check (skip in E2E_TEST_MODE) — mirrors poll-service.ts exactly
    let billable = false;
    if (!config.E2E_TEST_MODE) {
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

    // 9. Run poll with only the new models
    const confidenceThreshold = parseFloat(existingResult.confidenceThreshold || "0.95");
    const effectiveMaxCost = maxCostUsd ?? parseFloat(existingResult.maxCostUsd || "1.0");

    const pollResult = await runPoll(
      question,
      options,
      pollType,
      undefined, // no preset name needed
      confidenceThreshold,
      effectiveMaxCost,
      proposers,
    );

    // 10. Merge results into existing DB row (replace retried votes)
    const votesToKeep = retrySet.size > 0
      ? existingVotes.filter((v) => !retrySet.has(v.model_id))
      : existingVotes;
    const mergedVotes = [...votesToKeep, ...pollResult.votes];
    const mergedTally = tallyVotes(pollType, mergedVotes, options);

    // Adjust counters: subtract old retried vote stats before adding new
    const retriedCount = retrySet.size;
    const replacedCostSum = retrySet.size > 0
      ? existingVotes
          .filter((v) => retrySet.has(v.model_id))
          .reduce((sum, v) => sum + (v.estimated_cost || 0), 0)
      : 0;

    const newTotalCost = parseFloat(existingResult.totalCostUsd) - replacedCostSum + pollResult.costs.total_estimated_cost;
    const newModelsRequested = existingResult.modelsRequested - retriedCount + pollResult.models_requested;
    const newModelsSucceeded = existingResult.modelsSucceeded + pollResult.models_succeeded;
    const newModelsFailed = existingResult.modelsFailed - retriedCount + pollResult.models_failed;
    const newModelsSkipped = existingResult.modelsSkipped + pollResult.models_skipped;
    const newGatherMs = (existingResult.gatherMs || 0) + pollResult.timing.gather_ms;
    const newTotalMs = (existingResult.totalMs || 0) + pollResult.timing.total_ms;
    const newStatus = newModelsSucceeded >= 2 ? "success" : (newModelsSucceeded >= 1 ? "partial" : "failed");

    await db
      .update(epResults)
      .set({
        votes: mergedVotes,
        tally: mergedTally.tally,
        winningOption: mergedTally.winning_option,
        isTie: mergedTally.is_tie,
        totalCostUsd: String(Math.round(newTotalCost * 1000000) / 1000000),
        modelsRequested: newModelsRequested,
        modelsSucceeded: newModelsSucceeded,
        modelsFailed: newModelsFailed,
        modelsSkipped: newModelsSkipped,
        gatherMs: newGatherMs,
        totalMs: newTotalMs,
        status: newStatus,
      })
      .where(eq(epResults.resultId, resultId));

    // 11. Meter billing for incremental cost (fire-and-forget; mirrors poll-service.ts)
    if (billable && pollResult.costs.total_estimated_cost > 0) {
      const costMills = Math.ceil(pollResult.costs.total_estimated_cost * 10000);
      const meterIdentifier = `ep-${resultId}-cont-${Date.now()}`;
      try {
        await accountClient.meterBilling({ specialistId: userId, costMills, identifier: meterIdentifier }, reqCtx);
      } catch (err) {
        log.error(
          { err, poll_id: resultId, meter_identifier: meterIdentifier },
          "continuation_meter_event_failed",
        );
      }
    }

    return {
      pollId: resultId,
      status: newStatus,
      continuation: {
        new_models: pollResult.models_requested,
        new_succeeded: pollResult.models_succeeded,
        new_failed: pollResult.models_failed,
        new_cost_usd: Math.round(pollResult.costs.total_estimated_cost * 1000000) / 1000000,
        new_votes: pollResult.votes,
      },
      winning_option: mergedTally.winning_option,
      is_tie: mergedTally.is_tie,
      tally: mergedTally.tally,
      total_models_succeeded: newModelsSucceeded,
      total_cost_usd: Math.round(newTotalCost * 1000000) / 1000000,
    };
  } finally {
    releaseUserLock(userId, currentLock, releaseFn);
  }
}
