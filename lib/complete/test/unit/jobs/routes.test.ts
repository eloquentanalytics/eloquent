import { describe, it, expect } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerWorkerRoutes } from "../../../src/jobs-routes.js";
import type { JobRow } from "../../../src/jobs.js";
import { CapturingPool } from "./_pool.js";

/**
 * §5.4–§5.7 of lib/complete/spec/SPEC.md — worker-pull HTTP surface.
 *
 *   POST /v1/jobs/claim                 — pull the next pending job
 *   POST /v1/jobs/{id}/heartbeat        — extend the lease
 *   POST /v1/jobs/{id}/result           — deliver (success branch)
 *   POST /v1/jobs/{id}/result           — deliver (error branch — same path)
 *   POST /v1/jobs/{id}/release          — voluntarily abandon a claim
 *
 * The pre-spec routes lived under /v1/internal/{claim,heartbeat/{id},
 * deliver/{id}}; they're renamed to the spec-canonical paths and
 * /v1/jobs/{id}/release joins the family.
 *
 * Auth is mounted at the /v1/* prefix in src/server.ts (resolveAuth +
 * requireAuth). These tests skip auth — they're route-shape tests, not
 * end-to-end gates. The §4 gate (kind='worker') is exercised by the
 * server-level test suite once §4.2 lands (task 40).
 */

function rowAt(over: Partial<JobRow> = {}): JobRow {
  const now = new Date();
  return {
    id: "00000000-0000-0000-0000-000000000001",
    caller_specialist_id: "00000000-0000-0000-0000-000000000002",
    idempotency_key: null,
    request_hash: "h",
    request_json: { model: "m", messages: [] } as JobRow["request_json"],
    status: "claimed",
    claim_specialist_id: "00000000-0000-0000-0000-000000000003",
    claim_epoch: 1,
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

function createApp(pool: CapturingPool) {
  const app = new OpenAPIHono();
  registerWorkerRoutes(app, { pool: pool as never, claimWindowMs: 30_000 });
  return app;
}

const WORKER_ID = "00000000-0000-0000-0000-000000000003";
const JOB_ID = "00000000-0000-0000-0000-000000000001";

describe("POST /v1/jobs/claim", () => {
  it("returns 200 + the leased job + claim_epoch when a row is claimed", async () => {
    const claimed = rowAt({ status: "claimed", claim_epoch: 5 });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [claimed], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request("/v1/jobs/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claim_specialist_id: WORKER_ID }),
    });

    expect(res.status).toBe(200);
    const json: {
      id: string;
      claim_epoch: number;
      claim_expires_at: string;
      request: Record<string, unknown>;
    } = await res.json();
    expect(json.id).toBe(JOB_ID);
    expect(json.claim_epoch).toBe(5);
    expect(json.claim_expires_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(json.request).toMatchObject({ model: "m" });
  });

  it("returns 204 when the queue is empty", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool);

    const res = await app.request("/v1/jobs/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claim_specialist_id: WORKER_ID }),
    });

    expect(res.status).toBe(204);
  });

  it("returns 400 on a malformed body", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool);

    const res = await app.request("/v1/jobs/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wrong_field: "x" }),
    });
    expect(res.status).toBe(400);
  });
});

describe("POST /v1/jobs/{id}/heartbeat", () => {
  it("returns 200 + new claim_expires_at when the lease is extended", async () => {
    const row = rowAt({
      status: "claimed",
      claim_epoch: 4,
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
      body: JSON.stringify({
        claim_specialist_id: WORKER_ID,
        claim_epoch: 4,
      }),
    });

    expect(res.status).toBe(200);
    const json: { claim_expires_at: string } = await res.json();
    expect(json.claim_expires_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("returns 409 when the fencing token is stale (rowCount=0)", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        claim_specialist_id: WORKER_ID,
        claim_epoch: 1,
      }),
    });

    expect(res.status).toBe(409);
  });
});

describe("POST /v1/jobs/{id}/result", () => {
  it("delivers a success response and returns 200", async () => {
    const delivered = rowAt({ status: "delivered", claim_epoch: 4 });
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
        claim_specialist_id: WORKER_ID,
        claim_epoch: 4,
        result: {
          id: "chatcmpl-1",
          object: "chat.completion",
          choices: [{ message: { role: "assistant", content: "hi" } }],
        },
      }),
    });

    expect(res.status).toBe(200);
  });

  it("accepts an error payload and writes status='failed'", async () => {
    const failed = rowAt({ status: "failed", claim_epoch: 4 });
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
        claim_specialist_id: WORKER_ID,
        claim_epoch: 4,
        error: { error: { type: "upstream_error", message: "boom" } },
      }),
    });

    expect(res.status).toBe(200);
  });

  it("returns 409 on a stale fencing token", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        claim_specialist_id: WORKER_ID,
        claim_epoch: 1,
        result: { id: "r" },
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
      body: JSON.stringify({
        claim_specialist_id: WORKER_ID,
        claim_epoch: 4,
      }),
    });

    expect(res.status).toBe(400);
  });
});

describe("POST /v1/jobs/{id}/release", () => {
  it("releases the claim and returns 200 with the reverted row", async () => {
    const released = rowAt({
      status: "pending",
      claim_specialist_id: null,
      claim_expires_at: null,
      claim_heartbeat_at: null,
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
      body: JSON.stringify({
        claim_specialist_id: WORKER_ID,
        claim_epoch: 4,
        reason: "graceful shutdown",
      }),
    });

    expect(res.status).toBe(200);
    const json: { id: string; status: string } = await res.json();
    expect(json.id).toBe(JOB_ID);
    expect(json.status).toBe("pending");
  });

  it("returns 409 on a stale fencing token", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        claim_specialist_id: WORKER_ID,
        claim_epoch: 1,
        reason: "stale",
      }),
    });

    expect(res.status).toBe(409);
  });

  it("returns 400 on a malformed body (missing reason)", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${JOB_ID}/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        claim_specialist_id: WORKER_ID,
        claim_epoch: 4,
      }),
    });
    expect(res.status).toBe(400);
  });
});

describe("legacy /v1/internal/* paths are gone", () => {
  it("POST /v1/internal/claim returns 404", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool);
    const res = await app.request("/v1/internal/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claim_specialist_id: WORKER_ID }),
    });
    expect(res.status).toBe(404);
  });
});
