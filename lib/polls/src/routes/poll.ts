import { Hono } from "hono";
import { nanoid } from "nanoid";
import { optionalAuth, requireAuth } from "../middleware/auth.js";
import { getAuth } from "eloquentsurfaces/auth";
import { pollRateLimit } from "../middleware/rate-limit.js";
import { log } from "../lib/logger.js";
import { executePoll, InsufficientBalanceError } from "../lib/poll-service.js";
import { parsePollInput, parseParsedPollQuestionOptions } from "../lib/poll-validation.js";
import { quickPollSummaryLine, tryQOnlyOptions } from "../lib/quick-poll-helpers.js";
import { handleFreePoll } from "../surfaces/free_unauthenticated_quick_poll.js";
import { resolvePollPreset } from "../lib/dial/presets.js";
import { db, epInputs, epResults } from "../db.js";
import { eq } from "drizzle-orm";
import {
  continuePoll,
  PollNotFoundError,
  PollNotOwnedError,
  NoNewModelsError,
  RetryFailedModelError,
} from "../lib/continue-poll-service.js";
import { requireSpecialistId } from "../lib/billing-guard.js";

const poll = new Hono();
const routeLog = log.child({ route: "poll" });

poll.post("/api/poll", optionalAuth, async (c, next) => {
  // Unauthenticated? Delegate to the free handler (has its own rate limiting)
  const userId = getAuth(c)?.specialistId ?? undefined;
  routeLog.info(
    { specialist_id_prefix: userId ? userId.slice(0, 8) : null, authenticated: !!userId },
    "poll_request_received",
  );
  if (!userId) {
    return handleFreePoll(c);
  }
  // Apply rate limiting only for authenticated requests
  return pollRateLimit(c, next);
}, async (c) => {
  const auth = getAuth(c);
  const userId = auth?.specialistId ?? "";

  const body = await c.req.json<{
    question?: string;
    prompt?: string; // backward compat alias
    options?: string[];
    q?: string;        // shorthand alias
    o?: string[];      // shorthand alias
    poll?: string;     // combined "Question? [A, B, C]" format
    poll_type?: string;
    preset?: string;
    confidence_threshold?: number;
    max_cost_usd?: number;
    surface?: string;
    profile?: string;
    dry_run?: boolean;
    model_selection_hint?: string;
    visibility?: string;
    async?: boolean;
  }>();

  // --- Shorthand input parsing ---
  // Resolve aliases: q → question, o → options
  const questionRaw = (body.question ?? body.prompt ?? body.q)?.trim();
  const optionsRaw = body.options ?? body.o;

  let question: string | undefined;
  let options: string[] | undefined;
  let isShorthand = false;

  if (body.poll) {
    // Parse "Question? [Option A, Option B, Option C]" format
    const match = body.poll.match(/^(.+?)\s*\[(.+)\]$/);
    if (!match) {
      return c.json({ error: "poll must be in format: 'Question? [Option A, Option B]'" }, 400);
    }
    question = match[1].trim();
    options = match[2].split(",").map((o) => o.trim()).filter((o) => o.length > 0);
    isShorthand = true;
  } else if (questionRaw && (!optionsRaw || optionsRaw.length === 0) && !body.prompt) {
    // Question-only shorthand: try to infer options from presets
    const inferred = tryQOnlyOptions(questionRaw);
    if (inferred) {
      question = questionRaw;
      options = inferred;
      isShorthand = true;
    }
    // If no preset match, fall through to standard parsePollInput which will
    // return "options is required" error — this is correct for full-format requests
  }

  // If shorthand resolved question+options, validate and execute with shorthand defaults
  if (isShorthand && question && options) {
    const parsed = parseParsedPollQuestionOptions(question, options);
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, 400);
    }

    try {
      const result = await executePoll({
        userId,
        email: auth?.email ?? "",
        question: parsed.question,
        options: parsed.options,
        preset: body.preset,
        confidenceThreshold: body.confidence_threshold ?? 0.95,
        maxCostUsd: body.max_cost_usd ?? 1.00,
        surface: body.surface || "zero_context_invocation",
        modelSelectionHint: body.model_selection_hint,
        requestId: c.get("requestId"),
      });

      return c.json({
        question: parsed.question,
        options: parsed.options,
        answer: result.winningOption,
        reasoning: quickPollSummaryLine(result),
        cost: Math.round(result.costs.total_estimated_cost * 1_000_000) / 1_000_000,
      });
    } catch (err) {
      if (err instanceof InsufficientBalanceError) {
        return c.json({ error: err.message }, 402);
      }
      return c.json({ error: "Poll execution failed" }, 500);
    }
  }

  // --- Full structured request (existing behavior) ---
  // If q/o aliases were used but not as shorthand (q+o together), normalize into body shape
  const fullBody = {
    question: questionRaw,
    prompt: body.prompt,
    options: optionsRaw,
  };

  const parsed = parsePollInput(fullBody);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, 400);
  }

  // Validate poll_type
  const pollType = body.poll_type || "fptp";
  if (pollType !== "fptp") {
    return c.json({ error: "poll_type must be \"fptp\"" }, 400);
  }

  // Validate confidence_threshold
  const confidenceThreshold = body.confidence_threshold ?? 0.95;
  if (typeof confidenceThreshold !== "number" || confidenceThreshold < 0 || confidenceThreshold > 1) {
    return c.json({ error: "confidence_threshold must be a number between 0 and 1" }, 400);
  }

  // Validate max_cost_usd
  const maxCostUsd = body.max_cost_usd ?? 1.0;
  if (typeof maxCostUsd !== "number" || maxCostUsd <= 0) {
    return c.json({ error: "max_cost_usd must be a positive number" }, 400);
  }

  // Determine surface attribution
  const surface = body.surface || "canonical_api_surface";

  // ── Async mode: create placeholder, fire in background, return 202 ──
  if (body.async) {
    routeLog.info({ specialist_id: userId }, "poll_async_placeholder_creating");
    const hex = nanoid(6);
    const today = new Date().toISOString().slice(0, 10);
    const resultId = `EP-${today}-${hex}`;

    // Insert placeholder input row
    const [dbInput] = await db.insert(epInputs).values({
      userId,
      prompt: parsed.question,
      options: parsed.options,
      pollType,
      modelPreset: resolvePollPreset(body.preset, body.model_selection_hint) ?? null,
      confidenceThreshold: String(confidenceThreshold),
      maxCostUsd: String(maxCostUsd),
      surface,
    }).returning();

    // Insert placeholder result row with "running" status
    await db.insert(epResults).values({
      resultId,
      userId,
      inputId: dbInput.id,
      gateId: "pending",
      status: "running",
      pollType,
      winningOption: null,
      isTie: false,
      tally: {},
      votes: [],
      totalCostUsd: "0",
      modelsRequested: 0,
      modelsSucceeded: 0,
      modelsFailed: 0,
      modelsSkipped: 0,
      earlyTerminated: false,
      terminationReason: null,
      confidenceThreshold: String(confidenceThreshold),
      maxCostUsd: String(maxCostUsd),
      gatherMs: 0,
      totalMs: 0,
      surface,
      visibility: body.visibility || "private",
    });

    // Fire poll execution in background — do not await
    executePoll({
      userId,
      email: auth?.email ?? "",
      question: parsed.question,
      options: parsed.options,
      pollType,
      preset: body.preset,
      confidenceThreshold,
      maxCostUsd,
      surface,
      modelSelectionHint: body.model_selection_hint,
      visibility: body.visibility,
      resultId,
      requestId: c.get("requestId"),
    }).catch(async (err) => {
      routeLog.error({ err, poll_id: resultId, specialist_id: userId }, "poll_async_failed");
      try {
        await db
          .update(epResults)
          .set({ status: "failed" })
          .where(eq(epResults.resultId, resultId));
      } catch (dbErr) {
        routeLog.error({ err: dbErr, poll_id: resultId }, "poll_mark_failed_db_error");
      }
    });

    return c.json({ poll_id: resultId, status: "running" }, 202);
  }

  // ── Sync mode (default, existing behavior) ──
  try {
    const result = await executePoll({
      userId,
      email: auth?.email ?? "",
      question: parsed.question,
      options: parsed.options,
      pollType,
      preset: body.preset,
      confidenceThreshold,
      maxCostUsd,
      surface,
      modelSelectionHint: body.model_selection_hint,
      visibility: body.visibility,
      requestId: c.get("requestId"),
    });

    return c.json({
      poll_id: result.pollId,
      status: result.status,
      outcome: result.outcome,
      question: parsed.question,
      options: parsed.options,
      poll_type: pollType,
      winning_option: result.winningOption,
      is_tie: result.isTie,
      confidence_threshold: result.confidenceThreshold,
      max_cost_usd: result.maxCostUsd,
      early_terminated: result.earlyTerminated,
      termination_reason: result.terminationReason,
      models_requested: result.modelsRequested,
      models_succeeded: result.modelsSucceeded,
      models_failed: result.modelsFailed,
      models_skipped: result.modelsSkipped,
      tally: result.tally,
      votes: result.votes,
      timing: result.timing,
      costs: result.costs,
    });
  } catch (err) {
    if (err instanceof InsufficientBalanceError) {
      return c.json({ error: err.message }, 402);
    }
    routeLog.error({ err, specialist_id: userId }, "poll_execution_error");
    return c.json({ error: "Poll execution failed" }, 500);
  }
});

// ── Continue poll: add new specialists to a completed poll ──

poll.post("/api/poll/:resultId/continue", requireAuth, pollRateLimit, async (c) => {
  // SPEC §1.3a — reject null-specialistId sessions before any billing call.
  const guard = requireSpecialistId(c);
  if (guard) return guard;

  const auth = getAuth(c);
  const userId = auth?.specialistId ?? "";
  const resultId = c.req.param("resultId");

  const body = await c.req.json<{
    model_ids?: string[];
    preset?: string;
    model_selection_hint?: string;
    max_cost_usd?: number;
    retry_model_ids?: string[];
  }>();

  // Validate: at least one model selection method required
  if (!body.model_ids?.length && !body.preset && !body.model_selection_hint && !body.retry_model_ids?.length) {
    return c.json({ error: "At least one of model_ids, preset, model_selection_hint, or retry_model_ids is required" }, 400);
  }

  try {
    // For retry requests, pass retry IDs as both modelIds (to run) and retryModelIds (for replace logic)
    const effectiveModelIds = body.retry_model_ids?.length ? body.retry_model_ids : body.model_ids;
    const result = await continuePoll({
      userId,
      email: auth?.email ?? "",
      resultId,
      modelIds: effectiveModelIds,
      preset: body.retry_model_ids?.length ? undefined : body.preset,
      modelSelectionHint: body.retry_model_ids?.length ? undefined : body.model_selection_hint,
      maxCostUsd: body.max_cost_usd,
      retryModelIds: body.retry_model_ids,
    });

    return c.json(result);
  } catch (err) {
    if (err instanceof PollNotFoundError) {
      return c.json({ error: err.message }, 404);
    }
    if (err instanceof PollNotOwnedError) {
      return c.json({ error: err.message }, 403);
    }
    if (err instanceof NoNewModelsError) {
      return c.json({ error: err.message }, 409);
    }
    if (err instanceof RetryFailedModelError) {
      return c.json({ error: err.message }, 400);
    }
    if (err instanceof InsufficientBalanceError) {
      return c.json({ error: err.message }, 402);
    }
    routeLog.error({ err, poll_id: resultId, specialist_id: userId }, "poll_continue_error");
    return c.json({ error: "Poll continuation failed" }, 500);
  }
});

export { poll };
