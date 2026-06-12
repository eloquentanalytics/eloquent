import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerClientJobRoutes } from "../../../src/jobs-routes.js";
import type { JobRow } from "../../../src/jobs.js";
import { CapturingPool } from "./_pool.js";

/**
 * §5.3, §5.8–§5.10 of lib/complete/spec/SPEC.md — caller-facing async
 * surface AFTER the 1:1 collapse (task 42).
 *
 *   POST /v1/jobs                 — async submit; 202 + pending envelope.
 *                                   Body REQUIRES specialist_id (§5.3.2).
 *   GET  /v1/jobs/{id}            — status only (no body)
 *   GET  /v1/jobs/{id}/result     — finished body or 409
 *   DELETE /v1/jobs/{id}          — cancel pending or in_progress
 */

const CALLER_ID = randomUUID();
const SPECIALIST_ID = randomUUID();

function rowAt(over: Partial<JobRow> = {}): JobRow {
  const now = new Date();
  return {
    id: randomUUID(),
    caller_specialist_id: CALLER_ID,
    specialist_id: SPECIALIST_ID,
    idempotency_key: null,
    request_hash: "h",
    request_json: {
      model: "m",
      specialist_id: SPECIALIST_ID,
      messages: [{ role: "user", content: "hi" }],
    } as JobRow["request_json"],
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

type AuthOverride =
  | { kind: "caller"; specialistId: string }
  | { kind: "master" }
  | { kind: "none" };

function createApp(pool: CapturingPool, auth: AuthOverride = { kind: "caller", specialistId: CALLER_ID }) {
  const app = new OpenAPIHono();
  app.use(async (c, next) => {
    const setter = c as unknown as { set(k: string, v: unknown): void };
    if (auth.kind === "caller") {
      setter.set("eqAuth", {
        specialistId: auth.specialistId,
        email: null,
        isMaster: false,
        isOwner: false,
        method: "bearer",
      });
    } else if (auth.kind === "master") {
      setter.set("eqAuth", {
        specialistId: null,
        email: null,
        isMaster: true,
        isOwner: true,
        method: "master",
      });
    }
    // kind === "none" leaves eqAuth unset.
    await next();
  });
  registerClientJobRoutes(app, {
    pool: pool as never,
    jobDeadlineMs: 600_000,
  });
  return app;
}

/**
 * §5.10 — canonical recursive sort, matching the post-D4 `hashRequest`
 * implementation. Used by the idempotency-replay test to construct a
 * row whose `request_hash` will match the hash produced by `postJob`
 * for the same body.
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = canonicalize((value as Record<string, unknown>)[k]);
    }
    return sorted;
  }
  return value;
}

describe("POST /v1/jobs (async submit) — specialist_id required (§5.3.2)", () => {
  it("returns 202 with the pending envelope when body includes specialist_id", async () => {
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
      body: JSON.stringify({
        model: "m",
        specialist_id: SPECIALIST_ID,
        messages: [{ role: "user", content: "hi" }],
      }),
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

  it("returns 400 when specialist_id is missing", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool);

    const res = await app.request("/v1/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "m",
        messages: [{ role: "user", content: "hi" }],
      }),
    });

    expect(res.status).toBe(400);
  });

  it("returns 400 when specialist_id is not a uuid", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool);

    const res = await app.request("/v1/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "m",
        specialist_id: "not-a-uuid",
        messages: [{ role: "user", content: "hi" }],
      }),
    });

    expect(res.status).toBe(400);
  });

  it("forwards specialist_id to the INSERT (binding at INSERT, §2.2)", async () => {
    const inserted = rowAt({ status: "pending" });
    const pool = new CapturingPool(({ text }) =>
      /^INSERT INTO jobs/i.test(text)
        ? { rows: [inserted], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    await app.request("/v1/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "m",
        specialist_id: SPECIALIST_ID,
        messages: [{ role: "user", content: "hi" }],
      }),
    });

    const insert = pool.findQueryRegex(/^INSERT INTO jobs/i);
    expect(insert).toBeDefined();
    expect(insert!.values).toContain(SPECIALIST_ID);
  });

  it("replays an existing row when Idempotency-Key matches", async () => {
    const { createHash } = await import("node:crypto");
    const requestBody = {
      model: "m",
      specialist_id: SPECIALIST_ID,
      messages: [{ role: "user", content: "hi" }],
    };
    const existing = rowAt({
      idempotency_key: "ik-1",
      status: "delivered",
      request_hash: createHash("sha256")
        .update(JSON.stringify(canonicalize(requestBody)))
        .digest("hex"),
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
      body: JSON.stringify(requestBody),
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
      body: JSON.stringify({
        model: "m",
        specialist_id: SPECIALIST_ID,
        messages: [{ role: "user", content: "hi" }],
      }),
    });

    expect(res.status).toBe(409);
  });
});

describe("GET /v1/jobs/{id} (status)", () => {
  it("returns 200 with lifecycle metadata for an existing job", async () => {
    const row = rowAt({ status: "in_progress" });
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
    expect(json.status).toBe("in_progress");
    expect(json.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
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

  it("returns 409 when the job is in_progress", async () => {
    const row = rowAt({ status: "in_progress" });
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool);

    const res = await app.request(`/v1/jobs/${row.id}/result`);
    expect(res.status).toBe(409);
    const json: { status: string } = await res.json();
    expect(json.status).toBe("in_progress");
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

  /**
   * §4.19 / §5.10 — caller binding on DELETE.
   *
   *   The requester's caller_specialist_id MUST match the row's
   *   caller_specialist_id, OR the bearer must be the master key. A
   *   mismatch is reported as 404 (per the §5.4 envelope, "row not found"
   *   and "principal not permitted" are merged to avoid leaking
   *   existence).
   */
  it("returns 404 when a foreign caller tries to cancel another caller's job (§4.19)", async () => {
    const FOREIGN_CALLER = randomUUID();
    const ownedRow = rowAt({ status: "pending" }); // caller_specialist_id = CALLER_ID
    const pool = new CapturingPool(({ text }) =>
      /^SELECT/i.test(text)
        ? { rows: [ownedRow], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool, { kind: "caller", specialistId: FOREIGN_CALLER });

    const res = await app.request(`/v1/jobs/${ownedRow.id}`, { method: "DELETE" });
    expect(res.status).toBe(404);
    // Must NOT have issued the UPDATE — the gate runs before cancelJob.
    expect(pool.findQueryRegex(/^UPDATE jobs/i)).toBeUndefined();
  });

  it("returns 200 when the owning caller cancels their own job (§4.19)", async () => {
    const pending = rowAt({ status: "pending" });
    const cancelled = rowAt({ id: pending.id, status: "cancelled" });
    const pool = new CapturingPool(({ text }) => {
      if (/^SELECT/i.test(text)) return { rows: [pending], rowCount: 1 };
      if (/^UPDATE jobs/i.test(text)) return { rows: [cancelled], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    const app = createApp(pool, { kind: "caller", specialistId: pending.caller_specialist_id });

    const res = await app.request(`/v1/jobs/${pending.id}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    const json: { id: string; status: string } = await res.json();
    expect(json.status).toBe("cancelled");
  });

  it("returns 200 when the master key cancels any caller's job (§4.18 master bypass)", async () => {
    const pending = rowAt({ status: "pending" });
    const cancelled = rowAt({ id: pending.id, status: "cancelled" });
    const pool = new CapturingPool(({ text }) => {
      if (/^SELECT/i.test(text)) return { rows: [pending], rowCount: 1 };
      if (/^UPDATE jobs/i.test(text)) return { rows: [cancelled], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    const app = createApp(pool, { kind: "master" });

    const res = await app.request(`/v1/jobs/${pending.id}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    const json: { id: string; status: string } = await res.json();
    expect(json.status).toBe("cancelled");
  });

  it("returns 401 when there is no auth context (no caller, not master)", async () => {
    const pending = rowAt({ status: "pending" });
    const pool = new CapturingPool(({ text }) =>
      /^SELECT/i.test(text)
        ? { rows: [pending], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );
    const app = createApp(pool, { kind: "none" });

    const res = await app.request(`/v1/jobs/${pending.id}`, { method: "DELETE" });
    expect(res.status).toBe(401);
  });
});

/**
 * §5.2.2 — sync facade returns 202 on wait-budget timeout, NOT 504.
 * The 504 path is reserved for status='expired' (deadline reached).
 * This is the bug fix: re-POSTing with the same Idempotency-Key
 * idempotency-replays the row back into another wait cycle.
 */
describe("POST /v1/chat/completions wait-budget timeout (§5.2.2)", () => {
  it("returns 202 with the pending envelope when the wait budget expires before terminal", async () => {
    // This test imports the sync facade directly because the
    // jobs-routes.ts client routes don't include /v1/chat/completions.
    // The sync facade lives in server.ts + handler.ts; we test the
    // handler's contract here at the route level.
    const { createApp: createServerApp } = await import("../../../src/server.js");
    const { handleChatCompletion: _handleChatCompletion, JobPendingError } =
      await import("../../../src/handler.js");
    expect(JobPendingError).toBeDefined();
    expect(createServerApp).toBeDefined();

    // The handler module is wired in server.ts. The contract we assert:
    // when waitForTerminal returns a non-terminal row (pending or
    // in_progress past wait budget), the route emits HTTP 202 with the
    // pending envelope. This is verified via a route-level test that
    // wires a real handler with a pool that returns a row whose status
    // stays 'pending' for the duration of the poll.
    //
    // The mocked pool returns 'pending' forever; the small wait budget
    // makes the assertion run quickly.
    const pendingRow = rowAt({ status: "pending" });
    const pool = new CapturingPool(({ text }) => {
      if (/^INSERT INTO jobs/i.test(text)) {
        return { rows: [pendingRow], rowCount: 1 };
      }
      if (/SELECT \* FROM jobs WHERE id/i.test(text)) {
        return { rows: [pendingRow], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const app = createServerApp(
      {
        pool: pool as never,
        waitBudgetMs: 50,
        pollIntervalMs: 10,
        jobDeadlineMs: 600_000,
        eloquentApiKey: "eqk-test-master",
      },
      { masterCallerSpecialistId: CALLER_ID },
    );

    const res = await app.request("/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer eqk-test-master",
      },
      body: JSON.stringify({
        model: "m",
        specialist_id: SPECIALIST_ID,
        messages: [{ role: "user", content: "hi" }],
      }),
    });

    expect(res.status).toBe(202);
    const json: { id: string; object: string; status: string; status_url: string } =
      await res.json();
    expect(json.object).toBe("chat.completion.pending");
    expect(json.status).toBe("pending");
    expect(json.status_url).toBe(`/v1/jobs/${pendingRow.id}`);
  });
});
