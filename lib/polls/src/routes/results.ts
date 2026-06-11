import { Hono } from "hono";
import { db, epResults, epInputs } from "../db.js";
import { eq, desc } from "drizzle-orm";
import { requireAuth } from "../middleware/auth.js";
import { getAuth } from "eloquentsurfaces/auth";

const results = new Hono();

// GET /api/results/recent — Last 5 public results for landing feed (unauthenticated)
results.get("/api/results/recent", async (c) => {
  const rows = await db
    .select({
      resultId: epResults.resultId,
      pollType: epResults.pollType,
      winningOption: epResults.winningOption,
      isTie: epResults.isTie,
      modelsRequested: epResults.modelsRequested,
      modelsSucceeded: epResults.modelsSucceeded,
      modelsSkipped: epResults.modelsSkipped,
      earlyTerminated: epResults.earlyTerminated,
      terminationReason: epResults.terminationReason,
      createdAt: epResults.createdAt,
      question: epInputs.prompt,
    })
    .from(epResults)
    .leftJoin(epInputs, eq(epResults.inputId, epInputs.id))
    .where(eq(epResults.visibility, "public"))
    .orderBy(desc(epResults.createdAt))
    .limit(5);

  return c.json(rows);
});

// GET /api/results/:resultId — Single result detail (public, shareable)
results.get("/api/results/:resultId", async (c) => {
  const resultId = c.req.param("resultId");
  const rows = await db
    .select({
      resultId: epResults.resultId,
      inputId: epResults.inputId,
      status: epResults.status,
      pollType: epResults.pollType,
      winningOption: epResults.winningOption,
      isTie: epResults.isTie,
      tally: epResults.tally,
      votes: epResults.votes,
      modelsRequested: epResults.modelsRequested,
      modelsSucceeded: epResults.modelsSucceeded,
      modelsFailed: epResults.modelsFailed,
      modelsSkipped: epResults.modelsSkipped,
      earlyTerminated: epResults.earlyTerminated,
      terminationReason: epResults.terminationReason,
      confidenceThreshold: epResults.confidenceThreshold,
      maxCostUsd: epResults.maxCostUsd,
      totalCostUsd: epResults.totalCostUsd,
      gatherMs: epResults.gatherMs,
      totalMs: epResults.totalMs,
      visibility: epResults.visibility,
      surface: epResults.surface,
      createdAt: epResults.createdAt,
    })
    .from(epResults)
    .where(eq(epResults.resultId, resultId))
    .limit(1);

  if (rows.length === 0) {
    return c.json({ error: "Result not found" }, 404);
  }

  const row = rows[0];

  // Join with epInputs to get question and options
  const inputs = await db
    .select({ prompt: epInputs.prompt, options: epInputs.options })
    .from(epInputs)
    .where(eq(epInputs.id, row.inputId))
    .limit(1);

  const input = inputs[0];

  return c.json({
    poll_id: row.resultId,
    status: row.status,
    question: input?.prompt ?? null,
    options: input?.options ?? [],
    poll_type: row.pollType,
    winning_option: row.winningOption,
    is_tie: row.isTie,
    confidence_threshold: row.confidenceThreshold ? Number(row.confidenceThreshold) : null,
    max_cost_usd: row.maxCostUsd ? Number(row.maxCostUsd) : null,
    early_terminated: row.earlyTerminated,
    termination_reason: row.terminationReason,
    models_skipped: row.modelsSkipped,
    tally: row.tally,
    votes: row.votes,
    models_requested: row.modelsRequested,
    models_succeeded: row.modelsSucceeded,
    models_failed: row.modelsFailed,
    visibility: row.visibility,
    total_cost_usd: row.totalCostUsd ? Number(row.totalCostUsd) : null,
    surface: row.surface,
    timing: {
      gather_ms: row.gatherMs,
      total_ms: row.totalMs,
    },
    created_at: row.createdAt,
  });
});

// GET /api/results — Paginated history (auth required, user-filtered)
results.get("/api/results", requireAuth, async (c) => {
  const limit = Math.min(parseInt(c.req.query("limit") || "20"), 100);
  const offset = parseInt(c.req.query("offset") || "0");
  const userId = getAuth(c)?.specialistId ?? "";

  const rows = await db
    .select({
      resultId: epResults.resultId,
      status: epResults.status,
      pollType: epResults.pollType,
      winningOption: epResults.winningOption,
      isTie: epResults.isTie,
      modelsRequested: epResults.modelsRequested,
      modelsSucceeded: epResults.modelsSucceeded,
      modelsSkipped: epResults.modelsSkipped,
      earlyTerminated: epResults.earlyTerminated,
      terminationReason: epResults.terminationReason,
      totalCostUsd: epResults.totalCostUsd,
      totalMs: epResults.totalMs,
      createdAt: epResults.createdAt,
      question: epInputs.prompt,
    })
    .from(epResults)
    .leftJoin(epInputs, eq(epResults.inputId, epInputs.id))
    .where(eq(epResults.userId, userId))
    .orderBy(desc(epResults.createdAt))
    .limit(limit)
    .offset(offset);

  return c.json(rows);
});

export { results };
