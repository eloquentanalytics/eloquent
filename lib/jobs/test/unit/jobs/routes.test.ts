import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerWorkerRoutes } from "../../../src/jobs-routes.js";
import type { JobRow } from "../../../src/jobs.js";
import { CapturingPool } from "./_pool.js";

/**
 * §5.4–§5.7 of lib/jobs/spec/SPEC.md — worker-pull HTTP surface
 * AFTER the 1:1 collapse (task 42).
 *
 *   POST /v1/jobs/next                  — replaces /v1/jobs/claim; no body
 *   POST /v1/jobs/{id}/heartbeat        — no body
 *   POST /v1/jobs/{id}/result           — { result } | { error }
 *   POST /v1/jobs/{id}/release          — { reason }
 *
 * The auth middleware sets eqAuth (getAuth(c)?.specialistId) to the
 * operating specialist. Routes read that — there is no specialist or
 * claim_epoch in any request body. The §4 gate is simply "authenticated
 * specialist" (master bypasses); there is no per-specialist role gate.
 * That authenticated-vs-anonymous gate is exercised by the server-level
 * test suite.
 */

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
 * Mount the worker routes on a Hono app, with a stub middleware that
 * pretends the shared auth layer has resolved the worker specialist into
 * eqAuth (getAuth(c)?.specialistId === WORKER_ID). This is the contract
 * the real eloquentsurfaces/auth middleware satisfies (SPEC §4); we test
 * the route in isolation by simulating the resolved context.
 */
function createApp(pool: CapturingPool, specialistId: string = WORKER_ID) {
  const app = new OpenAPIHono();
  app.use(async (c, next) => {
    (c as unknown as { set(k: string, v: unknown): void }).set("eqAuth", {
      specialistId,
      email: null,
      isMaster: false,
      isOwner: false,
      method: "bearer",
    });
    await next();
  });
  registerWorkerRoutes(app, { pool: pool as never, claimWindowMs: 30_000 });
  return app;
}

describe("POST /v1/jobs/next (replaces /v1/jobs/claim)", () => {
  it("returns 200 + the fetched job when a row is returned", async () => {
    const fetched = rowAt({ status: "in_progress" });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [fetched], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request("/v1/jobs/next", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    const json: {
      id: string;
      claim_expires_at: string;
      request: Record<string, unknown>;
      deadline_at: string;
    } = await res.json();
    expect(json.id).toBe(JOB_ID);
    expect(json.claim_expires_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(json.request).toMatchObject({ model: "m" });
    // No claim_epoch on the response — fencing is gone.
    expect(json).not.toHaveProperty("claim_epoch");
  });

  it("returns 204 when the queue is empty for this specialist", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool);

    const res = await app.request("/v1/jobs/next", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(204);
  });

  it("passes the auth-resolved specialist into the SQL WHERE", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool, WORKER_ID);

    await app.request("/v1/jobs/next", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    const update = pool.findQueryRegex(/UPDATE jobs/, /specialist_id\s*=\s*\$\d+/);
    expect(update, "fetch UPDATE should bind the specialist into WHERE").toBeDefined();
    expect(update!.values).toContain(WORKER_ID);
  });

  it("returns 401 when no specialist is resolved (auth failure)", async () => {
    const pool = new CapturingPool();
    const app = new OpenAPIHono();
    // No middleware sets eqAuth — simulates unauthenticated.
    registerWorkerRoutes(app, { pool: pool as never, claimWindowMs: 30_000 });

    const res = await app.request("/v1/jobs/next", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(401);
  });
});

describe("legacy /v1/jobs/claim is gone", () => {
  it("POST /v1/jobs/claim returns 404 (no deprecation alias)", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool);
    const res = await app.request("/v1/jobs/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claim_specialist_id: WORKER_ID }),
    });
    expect(res.status).toBe(404);
  });
});

describe("POST /v1/jobs/{id}/heartbeat", () => {
  it("returns 200 + new claim_expires_at when the lease is extended", async () => {
    const row = rowAt({
      status: "in_progress",
      claim_expires_at: new Date(Date.now() + 30_000),
    });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // No body — specialist comes from auth context.
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    const json: { claim_expires_at: string } = await res.json();
    expect(json.claim_expires_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("returns 409 when the row no longer matches (wrong specialist or terminal)", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(409);
  });

  it("passes the auth-resolved specialist into the SQL WHERE", async () => {
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [rowAt()], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool, WORKER_ID);

    await app.request(`/v1/jobs/${JOB_ID}/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    const update = pool.findQueryRegex(/UPDATE jobs/, /specialist_id\s*=\s*\$\d+/);
    expect(update).toBeDefined();
    expect(update!.values).toContain(WORKER_ID);
  });
});

describe("POST /v1/jobs/{id}/result", () => {
  it("delivers a success response and returns 200", async () => {
    const delivered = rowAt({ status: "delivered" });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [delivered], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        // §5.6.1 — OpenAI-shaped result: choice carries index + finish_reason.
        result: {
          id: "chatcmpl-1",
          object: "chat.completion",
          choices: [
            { index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" },
          ],
        },
      }),
    });

    expect(res.status).toBe(200);
  });

  it("accepts an error payload and writes status='failed'", async () => {
    const failed = rowAt({ status: "failed" });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [failed], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        error: { error: { type: "upstream_error", message: "boom" } },
      }),
    });

    expect(res.status).toBe(200);
  });

  it("returns 409 when the row no longer matches (wrong specialist or terminal)", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // §5.6.1 — OpenAI-shaped result so the body passes the deliver gate and
      // the 409 comes from the non-matching row, not the shape check.
      body: JSON.stringify({
        result: {
          choices: [
            { index: 0, message: { role: "assistant", content: "x" }, finish_reason: "stop" },
          ],
        },
      }),
    });

    expect(res.status).toBe(409);
  });

  it("returns 400 when the body has neither result nor error", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
  });

  it("returns 400 when the body has BOTH result AND error (§5.6 XOR)", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        result: {
          choices: [
            { index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" },
          ],
        },
        error: { error: { type: "upstream_error", message: "boom" } },
      }),
    });

    expect(res.status).toBe(400);
    // The ambiguous body must NOT trigger an UPDATE — the row stays untouched.
    const update = pool.findQueryRegex(/^UPDATE jobs/i);
    expect(update, "no UPDATE must be issued when both result and error are present").toBeUndefined();
  });

  it("passes the auth-resolved specialist into the SQL WHERE on success", async () => {
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [rowAt({ status: "delivered" })], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool, WORKER_ID);

    await app.request(`/v1/jobs/${JOB_ID}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // §5.6.1 — OpenAI-shaped result so the gate passes and the UPDATE runs.
      body: JSON.stringify({
        result: {
          choices: [
            { index: 0, message: { role: "assistant", content: "x" }, finish_reason: "stop" },
          ],
        },
      }),
    });

    const update = pool.findQueryRegex(/UPDATE jobs/, /specialist_id\s*=\s*\$\d+/);
    expect(update).toBeDefined();
    expect(update!.values).toContain(WORKER_ID);
  });
});

describe("POST /v1/jobs/{id}/release", () => {
  it("releases the lease and returns 200 with the row flipped to 'pending'", async () => {
    const released = rowAt({
      status: "pending",
      claim_expires_at: null,
      claim_heartbeat_at: null,
      // specialist_id stays bound — sticky per §7.5.
    });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [released], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "graceful shutdown" }),
    });

    expect(res.status).toBe(200);
    const json: { id: string; status: string } = await res.json();
    expect(json.id).toBe(JOB_ID);
    expect(json.status).toBe("pending");
  });

  it("returns 409 when the row no longer matches", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "stale" }),
    });

    expect(res.status).toBe(409);
  });

  it("returns 400 on a malformed body (missing reason)", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it("does NOT clear specialist_id in the UPDATE — sticky per §7.5", async () => {
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [rowAt({ status: "pending" })], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool, WORKER_ID);

    await app.request(`/v1/jobs/${JOB_ID}/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "graceful shutdown" }),
    });

    const update = pool.findQueryRegex(
      /UPDATE jobs/,
      /status\s*=\s*'pending'/,
    );
    expect(update).toBeDefined();
    expect(update!.text).not.toMatch(/specialist_id\s*=\s*NULL/i);
  });
});

describe("legacy /v1/internal/* paths are gone", () => {
  it("POST /v1/internal/claim returns 404", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool);
    const res = await app.request("/v1/internal/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(404);
  });
});
