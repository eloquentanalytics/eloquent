import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerClientJobRoutes } from "../../../src/jobs-routes.js";
import type { JobRow } from "../../../src/jobs.js";
import { CapturingPool } from "./_pool.js";

/**
 * §5.3, §5.8–§5.10 of lib/complete/spec/SPEC.md — caller-facing async
 * surface for callers that want to submit jobs and poll for results
 * without holding a connection open through /v1/chat/completions.
 *
 *   POST /v1/jobs                 — async submit; 202 + pending envelope
 *   GET  /v1/jobs/{id}            — status only (no body)
 *   GET  /v1/jobs/{id}/result     — finished body or 409
 *   DELETE /v1/jobs/{id}          — cancel pending or claimed
 *
 * Owner-check (§4.3 "requester's caller_specialist_id matches the
 * row's") is deferred to a follow-up task: these tests assume auth
 * has already resolved an authenticated principal.
 */

const CALLER_ID = randomUUID();

function rowAt(over: Partial<JobRow> = {}): JobRow {
  const now = new Date();
  return {
    id: randomUUID(),
    caller_specialist_id: CALLER_ID,
    idempotency_key: null,
    request_hash: "h",
    request_json: {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    } as JobRow["request_json"],
    status: "pending",
    claim_specialist_id: null,
    claim_epoch: 0,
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

function createApp(pool: CapturingPool) {
  const app = new OpenAPIHono();
  // Stub the caller-specialist context that the server.ts middleware
  // would normally set. Routes that read c.get("callerSpecialistId")
  // see CALLER_ID without us needing the full auth middleware.
  app.use(async (c, next) => {
    (c as unknown as { set(k: string, v: unknown): void }).set(
      "callerSpecialistId",
      CALLER_ID,
    );
    await next();
  });
  registerClientJobRoutes(app, {
    pool: pool as never,
    jobDeadlineMs: 600_000,
  });
  return app;
}

describe("POST /v1/jobs (async submit)", () => {
  it("returns 202 with the pending envelope", async () => {
    const inserted = rowAt({ status: "pending" });
    const pool = new CapturingPool(({ text }) =>
      /^INSERT INTO jobs/i.test(text)
        ? { rows: [inserted], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request("/v1/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] }),
    });

    expect(res.status).toBe(202);
    const json: {
      id: string;
      object: string;
      status: string;
      retry_after_ms: number;
      status_url: string;
    } = await res.json();
    expect(json.id).toBe(inserted.id);
    expect(json.object).toBe("chat.completion.pending");
    expect(json.status).toBe("pending");
    expect(json.retry_after_ms).toBeGreaterThan(0);
    expect(json.status_url).toBe(`/v1/jobs/${inserted.id}`);
  });

  it("replays an existing row when Idempotency-Key matches", async () => {
    const existing = rowAt({
      idempotency_key: "ik-1",
      status: "delivered",
      // request_hash for { model: "m", messages: [{ role: "user", content: "hi" }] }
      // canonicalized by jobs.hashRequest:
      request_hash:
        // computed lazily so we don't have to manually re-hash.
        // The test just supplies the same request body; the impl
        // computes the hash and confirms it matches.
        "computed-at-runtime",
    });
    // Patch the existing row's hash so the SELECT branch returns it
    // with the SAME hash the impl will compute.
    const { createHash } = await import("node:crypto");
    existing.request_hash = createHash("sha256")
      .update(
        JSON.stringify(
          { model: "m", messages: [{ role: "user", content: "hi" }] },
          ["messages", "model"],
        ),
      )
      .digest("hex");

    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [existing], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request("/v1/jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "ik-1",
      },
      body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] }),
    });

    expect(res.status).toBe(202);
    const json: { id: string } = await res.json();
    expect(json.id).toBe(existing.id);
  });

  it("returns 409 on an Idempotency-Key hash conflict", async () => {
    const existing = rowAt({
      idempotency_key: "ik-1",
      request_hash: "different-hash",
    });
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [existing], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request("/v1/jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "ik-1",
      },
      body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] }),
    });

    expect(res.status).toBe(409);
  });
});

describe("GET /v1/jobs/{id} (status)", () => {
  it("returns 200 with lifecycle metadata for an existing job", async () => {
    const row = rowAt({ status: "claimed", claim_epoch: 3 });
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${row.id}`);
    expect(res.status).toBe(200);
    const json: {
      id: string;
      status: string;
      created_at: string;
      claimed_at: string | null;
      claim_expires_at: string | null;
      deadline_at: string;
    } = await res.json();
    expect(json.id).toBe(row.id);
    expect(json.status).toBe("claimed");
    expect(json.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // request_json and result_json should NOT be in the status response
    expect(json).not.toHaveProperty("request_json");
    expect(json).not.toHaveProperty("result_json");
  });

  it("returns 404 for an unknown job", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${randomUUID()}`);
    expect(res.status).toBe(404);
  });
});

describe("GET /v1/jobs/{id}/result", () => {
  it("returns 200 with result_json when delivered", async () => {
    const row = rowAt({
      status: "delivered",
      result_json: {
        id: "chatcmpl-1",
        object: "chat.completion",
        choices: [{ message: { role: "assistant", content: "hi" } }],
      } as never,
    });
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${row.id}/result`);
    expect(res.status).toBe(200);
    const json: { id: string; object: string } = await res.json();
    expect(json.id).toBe("chatcmpl-1");
    expect(json.object).toBe("chat.completion");
  });

  it("returns 409 when the job is still pending", async () => {
    const row = rowAt({ status: "pending" });
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${row.id}/result`);
    expect(res.status).toBe(409);
    const json: { status: string } = await res.json();
    expect(json.status).toBe("pending");
  });

  it("returns 502 with error_json when failed", async () => {
    const row = rowAt({
      status: "failed",
      error_json: { error: { type: "upstream_error", message: "boom" } },
    });
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${row.id}/result`);
    expect(res.status).toBe(502);
  });

  it("returns 504 with error envelope when expired", async () => {
    const row = rowAt({
      status: "expired",
      error_json: { error: { type: "timeout", message: "deadline" } },
    });
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${row.id}/result`);
    expect(res.status).toBe(504);
  });

  it("returns 404 for an unknown job", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${randomUUID()}/result`);
    expect(res.status).toBe(404);
  });
});

describe("DELETE /v1/jobs/{id}", () => {
  it("transitions a pending job to 'cancelled' and returns 200", async () => {
    const pending = rowAt({ status: "pending" });
    const cancelled = rowAt({ id: pending.id, status: "cancelled" });
    const pool = new CapturingPool(({ text }) => {
      if (/^SELECT/i.test(text)) {
        return { rows: [pending], rowCount: 1 };
      }
      if (/^UPDATE jobs/i.test(text)) {
        return { rows: [cancelled], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${pending.id}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    const json: { id: string; status: string } = await res.json();
    expect(json.id).toBe(pending.id);
    expect(json.status).toBe("cancelled");
  });

  it("idempotently returns 200 on a re-cancel of an already-terminal job", async () => {
    const delivered = rowAt({ status: "delivered" });
    const pool = new CapturingPool(({ text }) =>
      /^SELECT/i.test(text)
        ? { rows: [delivered], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${delivered.id}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    const json: { id: string; status: string } = await res.json();
    expect(json.status).toBe("delivered");
  });

  it("returns 404 for an unknown job", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${randomUUID()}`, { method: "DELETE" });
    expect(res.status).toBe(404);
  });
});
