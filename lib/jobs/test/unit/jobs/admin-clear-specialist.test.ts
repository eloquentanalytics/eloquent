import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerAdminClearSpecialistRoute } from "../../../src/jobs-routes.js";
import type { JobRow } from "../../../src/jobs.js";
import { CapturingPool } from "./_pool.js";

/**
 * §5.11.2 of lib/jobs/spec/SPEC.md — PATCH /v1/admin/jobs/{id}/clear-specialist
 * operator escape hatch for clearing a stuck specialist binding.
 *
 * Master-key-only. On a non-terminal job (pending or in_progress):
 *   - Resets status → 'pending', clears lease columns, leaves specialist_id.
 * Guards:
 *   - 401 on non-master / unauthenticated
 *   - 404 on unknown job ID
 *   - 409 on a terminal job (delivered, failed, expired, cancelled)
 *
 * Auth check mirrors §5.11.1: getAuth(c)?.isMaster === true.
 * The auth middleware is stubbed directly so the route runs in isolation.
 */

const SPECIALIST_ID = randomUUID();
const CALLER_ID = randomUUID();

type AuthState =
  | { kind: "master" }
  | { kind: "issued"; callerSpecialistId: string }
  | { kind: "none" };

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

/**
 * Mount the clear-specialist route with a stub auth middleware.
 */
function createApp(pool: CapturingPool, auth: AuthState) {
  const app = new OpenAPIHono();
  app.use(async (c, next) => {
    const setter = c as unknown as { set(k: string, v: unknown): void };
    if (auth.kind === "master") {
      setter.set("eqAuth", {
        specialistId: null,
        email: null,
        isMaster: true,
        isOwner: true,
        method: "master",
      });
    } else if (auth.kind === "issued") {
      setter.set("eqAuth", {
        specialistId: auth.callerSpecialistId,
        email: null,
        isMaster: false,
        isOwner: false,
        method: "bearer",
      });
    }
    // kind === "none" leaves eqAuth unset, emulating an unauthenticated request.
    await next();
  });
  registerAdminClearSpecialistRoute(app, { pool: pool as never });
  return app;
}

// ---------------------------------------------------------------------------
// Auth gating (§5.11.2)
// ---------------------------------------------------------------------------

describe("PATCH /v1/admin/jobs/{id}/clear-specialist — auth (§5.11.2)", () => {
  it("returns 401 with no bearer / no auth context", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool, { kind: "none" });

    const res = await app.request(
      `/v1/admin/jobs/${randomUUID()}/clear-specialist`,
      { method: "PATCH" },
    );
    expect(res.status).toBe(401);
    const json: unknown = await res.json();
    expect(json).toMatchObject({ error: { type: "authentication_error" } });
  });

  it("returns 401 with a non-master issued key", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool, {
      kind: "issued",
      callerSpecialistId: CALLER_ID,
    });

    const res = await app.request(
      `/v1/admin/jobs/${randomUUID()}/clear-specialist`,
      { method: "PATCH" },
    );
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Not-found guard (§5.11.2)
// ---------------------------------------------------------------------------

describe("PATCH /v1/admin/jobs/{id}/clear-specialist — not found (§5.11.2)", () => {
  it("returns 404 when the job does not exist", async () => {
    // Pool returns empty rows for every query (including the SELECT * FROM jobs).
    const pool = new CapturingPool();
    const app = createApp(pool, { kind: "master" });

    const res = await app.request(
      `/v1/admin/jobs/${randomUUID()}/clear-specialist`,
      { method: "PATCH" },
    );
    expect(res.status).toBe(404);
    const json: unknown = await res.json();
    expect(json).toMatchObject({ error: { type: "invalid_request_error" } });
  });

  it("returns 400 on a non-uuid job ID", async () => {
    const pool = new CapturingPool();
    const app = createApp(pool, { kind: "master" });

    const res = await app.request(
      `/v1/admin/jobs/not-a-uuid/clear-specialist`,
      { method: "PATCH" },
    );
    // Hono/zod-openapi rejects the path param before the handler runs.
    expect(res.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// Terminal-state guard (§5.11.2)
// ---------------------------------------------------------------------------

describe(
  "PATCH /v1/admin/jobs/{id}/clear-specialist — terminal guard (§5.11.2)",
  () => {
    const TERMINAL_STATUSES: JobRow["status"][] = [
      "delivered",
      "failed",
      "expired",
      "cancelled",
    ];

    for (const status of TERMINAL_STATUSES) {
      it(`returns 409 when job is '${status}'`, async () => {
        const job = rowAt({ status });
        const pool = new CapturingPool(({ text }) => {
          if (/SELECT \* FROM jobs/i.test(text)) {
            return { rows: [job], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        });
        const app = createApp(pool, { kind: "master" });

        const res = await app.request(
          `/v1/admin/jobs/${job.id}/clear-specialist`,
          { method: "PATCH" },
        );
        expect(res.status).toBe(409);
        const json: unknown = await res.json();
        expect(json).toMatchObject({ error: { type: "conflict" } });
        // The conflict message must mention the terminal status.
        expect(
          (json as { error: { message: string } }).error.message,
        ).toContain(status);
      });
    }
  },
);

// ---------------------------------------------------------------------------
// Happy path — pending job (§5.11.2)
// ---------------------------------------------------------------------------

describe(
  "PATCH /v1/admin/jobs/{id}/clear-specialist — happy path pending (§5.11.2)",
  () => {
    it("returns 200 { id, status:'pending' } and issues the UPDATE", async () => {
      const job = rowAt({ status: "pending" });
      const cleared = { ...job, status: "pending" as const, claim_expires_at: null, claim_heartbeat_at: null, claimed_at: null };

      const pool = new CapturingPool(({ text }) => {
        if (/SELECT \* FROM jobs/i.test(text)) {
          return { rows: [job], rowCount: 1 };
        }
        if (/UPDATE jobs/i.test(text)) {
          return { rows: [cleared], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      });
      const app = createApp(pool, { kind: "master" });

      const res = await app.request(
        `/v1/admin/jobs/${job.id}/clear-specialist`,
        { method: "PATCH" },
      );
      expect(res.status).toBe(200);
      const json: { id: string; status: string } = await res.json();
      expect(json.id).toBe(job.id);
      expect(json.status).toBe("pending");
    });

    it("issues a BEGIN/COMMIT transaction wrapping the UPDATE and audit", async () => {
      const job = rowAt({ status: "pending" });
      const cleared = { ...job, status: "pending" as const };

      const pool = new CapturingPool(({ text }) => {
        if (/SELECT \* FROM jobs/i.test(text)) return { rows: [job], rowCount: 1 };
        if (/UPDATE jobs/i.test(text)) return { rows: [cleared], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      });
      const app = createApp(pool, { kind: "master" });

      await app.request(`/v1/admin/jobs/${job.id}/clear-specialist`, {
        method: "PATCH",
      });

      const begin = pool.findQueryRegex(/BEGIN/i);
      const commit = pool.findQueryRegex(/COMMIT/i);
      expect(begin, "should issue BEGIN for the transaction").toBeDefined();
      expect(commit, "should issue COMMIT for the transaction").toBeDefined();
    });

    it("the UPDATE clears claim columns and sets status = 'pending'", async () => {
      const job = rowAt({ status: "pending" });
      const cleared = { ...job, status: "pending" as const };

      const pool = new CapturingPool(({ text }) => {
        if (/SELECT \* FROM jobs/i.test(text)) return { rows: [job], rowCount: 1 };
        if (/UPDATE jobs/i.test(text)) return { rows: [cleared], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      });
      const app = createApp(pool, { kind: "master" });

      await app.request(`/v1/admin/jobs/${job.id}/clear-specialist`, {
        method: "PATCH",
      });

      const update = pool.findQueryRegex(/UPDATE jobs/i);
      expect(update, "should issue an UPDATE against jobs").toBeDefined();
      // Must set status = 'pending' and NULL out the lease columns.
      expect(update!.text).toMatch(/status\s*=\s*'pending'/i);
      expect(update!.text).toMatch(/claim_expires_at\s*=\s*NULL/i);
      expect(update!.text).toMatch(/claim_heartbeat_at\s*=\s*NULL/i);
      // Job ID must be bound.
      expect(update!.values).toContain(job.id);
    });

    it("emits a job.specialist_cleared audit row inside the same tx", async () => {
      const job = rowAt({ status: "pending" });
      const cleared = { ...job, status: "pending" as const };

      const pool = new CapturingPool(({ text }) => {
        if (/SELECT \* FROM jobs/i.test(text)) return { rows: [job], rowCount: 1 };
        if (/UPDATE jobs/i.test(text)) return { rows: [cleared], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      });
      const app = createApp(pool, { kind: "master" });

      await app.request(`/v1/admin/jobs/${job.id}/clear-specialist`, {
        method: "PATCH",
      });

      // The event_type is bound as a parameter ($1), not embedded in the SQL
      // text. Look for an INSERT INTO audit_events whose values[0] is the
      // expected event type.
      const auditInsert = pool.calls.find(
        (q) =>
          /INSERT INTO audit_events/i.test(q.text) &&
          q.values[0] === "job.specialist_cleared",
      );
      expect(auditInsert, "should emit job.specialist_cleared audit").toBeDefined();

      // The audit must be ordered after the UPDATE and before COMMIT.
      const updateIdx = pool.indexOfRegex(/UPDATE jobs/i);
      const auditIdx = pool.calls.findIndex(
        (q) =>
          /INSERT INTO audit_events/i.test(q.text) &&
          q.values[0] === "job.specialist_cleared",
      );
      const commitIdx = pool.indexOfRegex(/COMMIT/i);
      expect(auditIdx).toBeGreaterThan(updateIdx);
      expect(auditIdx).toBeLessThan(commitIdx);
    });
  },
);

// ---------------------------------------------------------------------------
// Happy path — in_progress job (§5.11.2)
// ---------------------------------------------------------------------------

describe(
  "PATCH /v1/admin/jobs/{id}/clear-specialist — happy path in_progress (§5.11.2)",
  () => {
    it("clears an in_progress job back to pending", async () => {
      const now = new Date();
      const job = rowAt({
        status: "in_progress",
        claimed_at: now,
        claim_expires_at: new Date(now.getTime() + 30_000),
        claim_heartbeat_at: now,
      });
      const cleared = { ...job, status: "pending" as const, claimed_at: null, claim_expires_at: null, claim_heartbeat_at: null };

      const pool = new CapturingPool(({ text }) => {
        if (/SELECT \* FROM jobs/i.test(text)) return { rows: [job], rowCount: 1 };
        if (/UPDATE jobs/i.test(text)) return { rows: [cleared], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      });
      const app = createApp(pool, { kind: "master" });

      const res = await app.request(
        `/v1/admin/jobs/${job.id}/clear-specialist`,
        { method: "PATCH" },
      );
      expect(res.status).toBe(200);
      const json: { id: string; status: string } = await res.json();
      expect(json.id).toBe(job.id);
      expect(json.status).toBe("pending");
    });
  },
);
