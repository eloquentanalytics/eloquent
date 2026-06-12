/**
 * SPEC §5.6.1 — result-delivery shape gate on POST /v1/jobs/{id}/result.
 *
 * Drives the LIVE worker route (registerWorkerRoutes + a stub eqAuth
 * middleware + a CapturingPool) — the house pattern from
 * test/unit/jobs/routes.test.ts.
 *
 *   - A success delivery `{ result: <OpenAI chat.completion> }` whose result
 *     is OpenAI-shaped → 200 (the gate passes; the pool UPDATE flips the row
 *     to 'delivered').
 *   - A success delivery whose result is NOT OpenAI-shaped → 400 with the
 *     OpenAI error envelope, BEFORE the pool UPDATE (no row transition).
 *   - The error variant `{ error: <envelope> }` is exempt from the result
 *     schema and lands status='failed'.
 *
 * The pre-restoration DeliverBodySchema validated `result` as
 * z.record(unknown), so every malformed-result case is RED (it currently
 * reaches the pool: 200 on a matching row, 409 otherwise — never 400).
 */

import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerWorkerRoutes } from "../../src/jobs-routes.js";
import type { JobRow } from "../../src/jobs.js";
import { CapturingPool } from "../unit/jobs/_pool.js";
import {
  assertOpenAIErrorShape,
  openaiPlainText,
  openaiToolCalls,
  openaiToolCallsNullContent,
  openaiParallelToolCalls,
  openaiOSeriesReasoning,
  deepseekReasoningContent,
  anthropicToolUse,
  geminiGrounding,
  perplexityCitations,
  openaiLengthTruncated,
  openaiNullFinishReason,
  openaiMinimal,
  malformedEmptyChoices,
  malformedNoChoices,
  malformedNoFinishReason,
  malformedNoMessage,
  malformedNoIndex,
  malformedBadFinishReason,
  malformedBadUsage,
  upstreamError401,
} from "./_wire-fixtures.js";

const JOB_ID = randomUUID();
const WORKER_ID = randomUUID();
const CALLER_ID = randomUUID();

function rowAt(over: Partial<JobRow> = {}): JobRow {
  const now = new Date();
  return {
    id: JOB_ID,
    caller_specialist_id: CALLER_ID,
    specialist_id: WORKER_ID,
    idempotency_key: null,
    request_hash: "h",
    request_json: { model: "m", messages: [] } as JobRow["request_json"],
    status: "in_progress",
    claimed_at: now,
    claim_expires_at: new Date(now.getTime() + 30_000),
    claim_heartbeat_at: now,
    result_json: null,
    error_json: null,
    deadline_at: new Date(now.getTime() + 600_000),
    created_at: now,
    updated_at: now,
    ...over,
  };
}

/**
 * Worker route app whose pool UPDATE always matches (returns the delivered
 * row). So: a request that passes the §5.6.1 gate reaches the UPDATE → 200;
 * a request that fails the gate must 400 BEFORE the UPDATE.
 */
function appWithMatchingPool(deliveredStatus: JobRow["status"] = "delivered") {
  const app = new OpenAPIHono();
  app.use(async (c, next) => {
    (c as unknown as { set(k: string, v: unknown): void }).set("eqAuth", {
      specialistId: WORKER_ID,
      email: null,
      isMaster: false,
      isOwner: false,
      method: "bearer",
    });
    await next();
  });
  const pool = new CapturingPool(({ text }) =>
    /^UPDATE jobs/i.test(text)
      ? { rows: [rowAt({ status: deliveredStatus })], rowCount: 1 }
      : { rows: [], rowCount: 0 },
  );
  registerWorkerRoutes(app, { pool: pool as never, claimWindowMs: 30_000 });
  return { app, pool };
}

async function deliver(app: OpenAPIHono, body: unknown): Promise<Response> {
  return app.request(`/v1/jobs/${JOB_ID}/result`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ===========================================================================
// Valid OpenAI-shaped results → 200 (gate passes)
// ===========================================================================

describe("§5.6.1 valid result shapes are accepted (200)", () => {
  const cases: [string, unknown][] = [
    ["plain text, finish_reason stop", openaiPlainText],
    ["single tool_calls", openaiToolCalls],
    ["tool_calls with null content", openaiToolCallsNullContent],
    ["parallel tool_calls", openaiParallelToolCalls],
    ["o-series reasoning usage sidecar", openaiOSeriesReasoning],
    ["deepseek reasoning_content sidecar", deepseekReasoningContent],
    ["anthropic content-array message", anthropicToolUse],
    ["gemini grounding_metadata sidecar", geminiGrounding],
    ["perplexity top-level citations", perplexityCitations],
    ["finish_reason length", openaiLengthTruncated],
    ["finish_reason null", openaiNullFinishReason],
    ["minimal: choices only, no usage/id/object", openaiMinimal],
  ];

  for (const [name, result] of cases) {
    it(`accepts ${name}`, async () => {
      const { app } = appWithMatchingPool();
      const res = await deliver(app, { result });
      expect(res.status).toBe(200);
    });
  }

  it("passes the OpenAI-shaped result through to the UPDATE (gate before write)", async () => {
    const { app, pool } = appWithMatchingPool();
    const res = await deliver(app, { result: openaiPlainText });
    expect(res.status).toBe(200);
    const update = pool.findQueryRegex(/UPDATE jobs/);
    expect(update, "a valid result reaches the UPDATE").toBeDefined();
  });
});

// ===========================================================================
// Malformed results → 400 with envelope, BEFORE any UPDATE
// ===========================================================================

describe("§5.6.1 malformed result shapes are rejected (400)", () => {
  const cases: [string, unknown][] = [
    ["empty choices array", malformedEmptyChoices],
    ["choices omitted", malformedNoChoices],
    ["choice missing finish_reason", malformedNoFinishReason],
    ["choice missing message", malformedNoMessage],
    ["choice missing index", malformedNoIndex],
    ["finish_reason outside enum", malformedBadFinishReason],
    ["usage with non-numeric prompt_tokens", malformedBadUsage],
  ];

  for (const [name, result] of cases) {
    it(`rejects ${name} with 400`, async () => {
      const { app } = appWithMatchingPool();
      const res = await deliver(app, { result });
      expect(res.status).toBe(400);
    });
  }

  it("rejects a non-object result with 400", async () => {
    const { app } = appWithMatchingPool();
    const res = await deliver(app, { result: "not an object" });
    expect(res.status).toBe(400);
  });

  it("carries the OpenAI error envelope on the 400", async () => {
    const { app } = appWithMatchingPool();
    const res = await deliver(app, { result: malformedEmptyChoices });
    expect(res.status).toBe(400);
    const body = await res.json();
    assertOpenAIErrorShape(body);
  });

  it("does NOT reach the pool UPDATE on a gate failure (row untouched)", async () => {
    const { app, pool } = appWithMatchingPool();
    const res = await deliver(app, { result: malformedNoChoices });
    expect(res.status).toBe(400);
    const update = pool.findQueryRegex(/UPDATE jobs/);
    expect(update, "a rejected result must not transition the row").toBeUndefined();
  });
});

// ===========================================================================
// Error variant is exempt from the result schema
// ===========================================================================

describe("§5.6.1 error variant bypasses the result schema", () => {
  it("accepts an OpenAI-shaped error envelope and writes status='failed' (200)", async () => {
    const { app } = appWithMatchingPool("failed");
    const res = await deliver(app, { error: upstreamError401 });
    expect(res.status).toBe(200);
  });

  it("does not apply the choices[] requirement to the error variant", async () => {
    // An error envelope has no choices; it must NOT be rejected as a
    // malformed result.
    const { app } = appWithMatchingPool("failed");
    const res = await deliver(app, {
      error: { error: { message: "boom", type: "server_error", param: null, code: null } },
    });
    expect(res.status).toBe(200);
  });
});
