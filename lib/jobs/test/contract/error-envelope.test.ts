/**
 * SPEC §5 — OpenAI error-envelope shape per status class.
 *
 * complete emits `errorEnvelope(message, type)` =
 *   { error: { message, type, param: null, code: null } }
 * for every error path, and the server maps job-state and validation
 * failures onto a fixed set of HTTP statuses. The envelope code exists;
 * nothing asserted its SHAPE across the status classes the server actually
 * emits. This battery drives the LIVE endpoints and runs every reachable
 * error response through `assertOpenAIErrorShape` (ported from the
 * predecessor validators.ts), covering 401 / 404 / 409 / 422 / 502 / 504.
 *
 * (403 is not emitted by these worker routes: there is no per-specialist
 * role discriminator (SPEC §4.3) — every authenticated specialist may both
 * submit and claim jobs, so the only way to fail auth on these routes is to
 * be unauthenticated (401), never wrong-role (403). It is documented here,
 * not asserted, to keep the matrix honest.)
 */

import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createApp } from "../../src/server.js";
import {
  registerClientJobRoutes,
  registerWorkerRoutes,
} from "../../src/jobs-routes.js";
import type { JobRow } from "../../src/jobs.js";
import { CapturingPool } from "../unit/jobs/_pool.js";
import { assertOpenAIErrorShape } from "./_wire-fixtures.js";

const MASTER_KEY = "eqk-test-master";
const MASTER_CALLER_ID = randomUUID();
const SPECIALIST_ID = randomUUID();
const CALLER_ID = randomUUID();

function rowAt(over: Partial<JobRow> = {}): JobRow {
  const now = new Date();
  return {
    id: randomUUID(),
    caller_specialist_id: CALLER_ID,
    specialist_id: SPECIALIST_ID,
    idempotency_key: null,
    request_hash: "h",
    request_json: { model: "m", messages: [] } as JobRow["request_json"],
    status: "pending",
    claimed_at: null,
    claim_expires_at: null,
    claim_heartbeat_at: null,
    result_json: null,
    error_json: null,
    deadline_at: new Date(now.getTime() + 600_000),
    created_at: now,
    updated_at: now,
    ...over,
  };
}

/** Client routes app with a stubbed caller eqAuth. */
function clientApp(pool: CapturingPool) {
  const app = new OpenAPIHono();
  app.use(async (c, next) => {
    (c as unknown as { set(k: string, v: unknown): void }).set("eqAuth", {
      specialistId: CALLER_ID,
      email: null,
      isMaster: false,
      isOwner: false,
      method: "bearer",
    });
    await next();
  });
  registerClientJobRoutes(app, { pool: pool as never, jobDeadlineMs: 600_000 });
  return app;
}

/** Worker routes app with a stubbed worker eqAuth (or none, for 401). */
function workerApp(pool: CapturingPool, withAuth = true) {
  const app = new OpenAPIHono();
  if (withAuth) {
    app.use(async (c, next) => {
      (c as unknown as { set(k: string, v: unknown): void }).set("eqAuth", {
        specialistId: SPECIALIST_ID,
        email: null,
        isMaster: false,
        isOwner: false,
        method: "bearer",
      });
      await next();
    });
  }
  registerWorkerRoutes(app, { pool: pool as never, claimWindowMs: 30_000 });
  return app;
}

async function bodyOf(res: Response): Promise<unknown> {
  return res.json();
}

// ===========================================================================
// 401 — no principal resolved
// ===========================================================================

describe("error envelope — 401 unauthorized", () => {
  it("POST /v1/chat/completions with no caller specialist → 401 + envelope", async () => {
    // Master key configured but the caller resolves to a master whose
    // specialist id is null → the chat handler's "no caller specialist" 401.
    const app = createApp(
      {
        pool: new CapturingPool() as never,
        waitBudgetMs: 30,
        pollIntervalMs: 10,
        jobDeadlineMs: 600_000,
        eloquentApiKey: MASTER_KEY,
      },
      { masterCallerSpecialistId: null },
    );
    const res = await app.request("/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${MASTER_KEY}`,
      },
      body: JSON.stringify({
        model: "m",
        specialist_id: SPECIALIST_ID,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(res.status).toBe(401);
    assertOpenAIErrorShape(await bodyOf(res));
  });

  it("POST /v1/jobs/next with no worker specialist → 401 + envelope", async () => {
    const app = workerApp(new CapturingPool(), false);
    const res = await app.request("/v1/jobs/next", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(401);
    assertOpenAIErrorShape(await bodyOf(res));
  });

  it("POST /v1/jobs/{id}/result with no worker specialist → 401 + envelope", async () => {
    const app = workerApp(new CapturingPool(), false);
    const res = await app.request(`/v1/jobs/${randomUUID()}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ result: { choices: [{ index: 0, message: { role: "assistant", content: "x" }, finish_reason: "stop" }] } }),
    });
    expect(res.status).toBe(401);
    assertOpenAIErrorShape(await bodyOf(res));
  });
});

// ===========================================================================
// 404 — not found / not visible
// ===========================================================================

describe("error envelope — 404 not found", () => {
  it("GET /v1/jobs/{id} unknown → 404 + envelope", async () => {
    const app = clientApp(new CapturingPool(() => ({ rows: [], rowCount: 0 })));
    const res = await app.request(`/v1/jobs/${randomUUID()}`);
    expect(res.status).toBe(404);
    assertOpenAIErrorShape(await bodyOf(res));
  });

  it("GET /v1/jobs/{id}/result unknown → 404 + envelope", async () => {
    const app = clientApp(new CapturingPool(() => ({ rows: [], rowCount: 0 })));
    const res = await app.request(`/v1/jobs/${randomUUID()}/result`);
    expect(res.status).toBe(404);
    assertOpenAIErrorShape(await bodyOf(res));
  });

  it("DELETE /v1/jobs/{id} unknown → 404 + envelope", async () => {
    const app = clientApp(new CapturingPool(() => ({ rows: [], rowCount: 0 })));
    const res = await app.request(`/v1/jobs/${randomUUID()}`, { method: "DELETE" });
    expect(res.status).toBe(404);
    assertOpenAIErrorShape(await bodyOf(res));
  });
});

// ===========================================================================
// 409 — idempotency conflict / state conflict
// ===========================================================================

describe("error envelope — 409 conflict", () => {
  it("POST /v1/jobs idempotency hash conflict → 409 + envelope", async () => {
    const existing = rowAt({ idempotency_key: "ik-1", request_hash: "different-hash" });
    const app = clientApp(
      new CapturingPool(({ text }) =>
        /SELECT \* FROM jobs/i.test(text)
          ? { rows: [existing], rowCount: 1 }
          : { rows: [], rowCount: 0 },
      ),
    );
    const res = await app.request("/v1/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "ik-1" },
      body: JSON.stringify({
        model: "m",
        specialist_id: SPECIALIST_ID,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(res.status).toBe(409);
    assertOpenAIErrorShape(await bodyOf(res));
  });

  it("POST /v1/jobs/{id}/heartbeat on a non-matching row → 409 + envelope", async () => {
    const app = workerApp(new CapturingPool(() => ({ rows: [], rowCount: 0 })));
    const res = await app.request(`/v1/jobs/${randomUUID()}/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(409);
    assertOpenAIErrorShape(await bodyOf(res));
  });

  it("POST /v1/jobs/{id}/result on a non-matching row → 409 + envelope", async () => {
    const app = workerApp(new CapturingPool(() => ({ rows: [], rowCount: 0 })));
    const res = await app.request(`/v1/jobs/${randomUUID()}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        result: { choices: [{ index: 0, message: { role: "assistant", content: "x" }, finish_reason: "stop" }] },
      }),
    });
    expect(res.status).toBe(409);
    assertOpenAIErrorShape(await bodyOf(res));
  });

  it("POST /v1/jobs/{id}/release on a non-matching row → 409 + envelope", async () => {
    const app = workerApp(new CapturingPool(() => ({ rows: [], rowCount: 0 })));
    const res = await app.request(`/v1/jobs/${randomUUID()}/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "stale" }),
    });
    expect(res.status).toBe(409);
    assertOpenAIErrorShape(await bodyOf(res));
  });
});

// ===========================================================================
// 422 — schematic rejection (request-body contract, §5.2.4)
// ===========================================================================

describe("error envelope — 422 request rejection", () => {
  function syncApp() {
    return createApp(
      {
        pool: new CapturingPool() as never,
        waitBudgetMs: 30,
        pollIntervalMs: 10,
        jobDeadlineMs: 600_000,
        eloquentApiKey: MASTER_KEY,
      },
      { masterCallerSpecialistId: MASTER_CALLER_ID },
    );
  }

  it("unknown top-level key → 422 + envelope", async () => {
    const res = await syncApp().request("/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${MASTER_KEY}`,
      },
      body: JSON.stringify({
        model: "m",
        specialist_id: SPECIALIST_ID,
        messages: [{ role: "user", content: "hi" }],
        bogus_field: 1,
      }),
    });
    expect(res.status).toBe(422);
    assertOpenAIErrorShape(await bodyOf(res));
  });

  it("bad message role → 422 + envelope", async () => {
    const res = await syncApp().request("/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${MASTER_KEY}`,
      },
      body: JSON.stringify({
        model: "m",
        specialist_id: SPECIALIST_ID,
        messages: [{ role: "developer", content: "hi" }],
      }),
    });
    expect(res.status).toBe(422);
    assertOpenAIErrorShape(await bodyOf(res));
  });
});

// ===========================================================================
// 502 / 504 — terminal-failure echo on GET /v1/jobs/{id}/result
// ===========================================================================

describe("error envelope — 502 / 504 terminal echo", () => {
  it("GET result on a failed job → 502 + envelope", async () => {
    const row = rowAt({
      status: "failed",
      error_json: { error: { type: "upstream_error", message: "boom" } },
    });
    const app = clientApp(
      new CapturingPool(({ text }) =>
        /SELECT \* FROM jobs/i.test(text)
          ? { rows: [row], rowCount: 1 }
          : { rows: [], rowCount: 0 },
      ),
    );
    const res = await app.request(`/v1/jobs/${row.id}/result`);
    expect(res.status).toBe(502);
    assertOpenAIErrorShape(await bodyOf(res));
  });

  it("GET result on an expired job → 504 + envelope", async () => {
    const row = rowAt({
      status: "expired",
      error_json: { error: { type: "timeout", message: "deadline" } },
    });
    const app = clientApp(
      new CapturingPool(({ text }) =>
        /SELECT \* FROM jobs/i.test(text)
          ? { rows: [row], rowCount: 1 }
          : { rows: [], rowCount: 0 },
      ),
    );
    const res = await app.request(`/v1/jobs/${row.id}/result`);
    expect(res.status).toBe(504);
    assertOpenAIErrorShape(await bodyOf(res));
  });
});

// ===========================================================================
// errorEnvelope() unit shape — every field present, param/code null
// ===========================================================================

describe("errorEnvelope() shape contract", () => {
  it("produces { error: { message, type, param: null, code: null } }", async () => {
    const { errorEnvelope } = await import("../../src/server.js");
    const env = errorEnvelope("the message", "the_type");
    assertOpenAIErrorShape(env);
    expect(env.error.message).toBe("the message");
    expect(env.error.type).toBe("the_type");
    expect(env.error.param).toBeNull();
    expect(env.error.code).toBeNull();
  });
});
