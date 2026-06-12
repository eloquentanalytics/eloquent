import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  postJob,
  fetchNext,
  heartbeatClaim,
  deliverJob,
  releaseClaim,
  sweepStale,
  cancelJob,
  type JobRow,
} from "../../../src/jobs.js";
import { CapturingPool, type CapturedQuery } from "./_pool.js";

/**
 * §10 of lib/complete/spec/SPEC.md — audit_events ledger AFTER the
 * 1:1 collapse (task 42).
 *
 *   - job.claimed → job.started (worker beginning work; no claim race).
 *   - job.abandoned drops claim_epoch from its payload.
 *   - All other events stay.
 *
 * Each state-change function in src/jobs.ts goes through runInTx
 * (defined in src/audit.ts). The expected call shape per op is:
 *
 *   BEGIN
 *   UPDATE jobs SET ... RETURNING *      (or INSERT INTO jobs for postJob)
 *   INSERT INTO audit_events ...
 *   COMMIT
 */

const CALLER_ID = "00000000-0000-0000-0000-000000000002";
const WORKER_ID = "00000000-0000-0000-0000-000000000003";

function rowAt(over: Partial<JobRow> = {}): JobRow {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    caller_specialist_id: CALLER_ID,
    specialist_id: WORKER_ID,
    idempotency_key: null,
    request_hash: "h",
    request_json: {} as JobRow["request_json"],
    status: "in_progress",
    claimed_at: new Date(),
    claim_expires_at: new Date(Date.now() + 30_000),
    claim_heartbeat_at: new Date(),
    result_json: null,
    error_json: null,
    deadline_at: new Date(Date.now() + 600_000),
    created_at: new Date(),
    updated_at: new Date(),
    ...over,
  };
}

function txEnvelope(pool: CapturingPool): {
  beginIdx: number;
  commitIdx: number;
  rollbackIdx: number;
  auditInserts: CapturedQuery[];
} {
  return {
    beginIdx: pool.indexOfRegex(/^\s*BEGIN/i),
    commitIdx: pool.indexOfRegex(/^\s*COMMIT/i),
    rollbackIdx: pool.indexOfRegex(/^\s*ROLLBACK/i),
    auditInserts: pool.findAllQueriesRegex(/INSERT INTO audit_events/i),
  };
}

function eventTypeOf(audit: CapturedQuery): string {
  return audit.values[0] as string;
}

function payloadOf(audit: CapturedQuery): Record<string, unknown> {
  // Per src/audit.ts post-task-42 cleanup, the INSERT has 5 params:
  // ($1 event_type, $2 job_id, $3 actor_specialist_id, $4 correlation_id, $5 payload).
  // payload jsonb is values[4].
  return audit.values[4] as Record<string, unknown>;
}

describe("§10 audit emits — postJob", () => {
  it("emits job.submitted on a fresh insert, inside the same tx", async () => {
    const inserted = rowAt({ status: "pending" });
    const pool = new CapturingPool(({ text }) =>
      /^INSERT INTO jobs/i.test(text)
        ? { rows: [inserted], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await postJob(pool as unknown as never, {
      callerSpecialistId: inserted.caller_specialist_id,
      specialistId: inserted.specialist_id,
      idempotencyKey: null,
      request: { model: "x", messages: [] } as never,
      deadlineMs: 60_000,
    });

    const env = txEnvelope(pool);
    expect(env.beginIdx, "BEGIN missing").toBeGreaterThanOrEqual(0);
    expect(env.commitIdx, "COMMIT missing").toBeGreaterThan(env.beginIdx);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.submitted");
    // Canary: the audit_events INSERT must not reference the dropped
    // claim_epoch column (task-42 greenfield cleanup).
    expect(env.auditInserts[0].text).not.toMatch(/claim_epoch/i);
  });

  it("emits job.replayed when an idempotency key hits an existing row", async () => {
    const existing = rowAt({
      status: "delivered",
      idempotency_key: "ik-1",
      request_hash: createHash("sha256")
        .update(JSON.stringify({ messages: [], model: "x" }, ["messages", "model"]))
        .digest("hex"),
    });
    const pool = new CapturingPool(({ text }) =>
      /SELECT \* FROM jobs/i.test(text)
        ? { rows: [existing], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await postJob(pool as unknown as never, {
      callerSpecialistId: existing.caller_specialist_id,
      specialistId: existing.specialist_id,
      idempotencyKey: "ik-1",
      request: { model: "x", messages: [] } as never,
      deadlineMs: 60_000,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.replayed");
  });
});

describe("§10 audit emits — fetchNext", () => {
  it("emits job.started (renamed from job.claimed) when a row is fetched", async () => {
    const fetched = rowAt({ status: "in_progress" });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [fetched], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await fetchNext(pool as unknown as never, {
      specialistId: fetched.specialist_id,
      claimWindowMs: 30_000,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.started");
    // The 'job.claimed' vocabulary is gone.
    expect(eventTypeOf(env.auditInserts[0])).not.toBe("job.claimed");
  });

  it("does NOT emit when there is no pending job to fetch", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));

    await fetchNext(pool as unknown as never, {
      specialistId: WORKER_ID,
      claimWindowMs: 30_000,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(0);
    expect(env.beginIdx).toBeGreaterThanOrEqual(0);
    expect(env.commitIdx).toBeGreaterThan(env.beginIdx);
  });
});

describe("§10 audit emits — heartbeatClaim / deliverJob / releaseClaim", () => {
  it("heartbeatClaim emits job.heartbeat with the new claim_expires_at", async () => {
    const row = rowAt({ status: "in_progress" });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await heartbeatClaim(pool as unknown as never, {
      jobId: row.id,
      specialistId: row.specialist_id,
      claimWindowMs: 30_000,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.heartbeat");
    const payload = payloadOf(env.auditInserts[0]);
    expect(payload).toHaveProperty("new_claim_expires_at");
  });

  it("deliverJob(result) emits job.delivered", async () => {
    const row = rowAt({ status: "delivered" });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await deliverJob(pool as unknown as never, {
      jobId: row.id,
      specialistId: row.specialist_id,
      result: { id: "r" } as never,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.delivered");
  });

  it("deliverJob(error) emits job.failed", async () => {
    const row = rowAt({ status: "failed" });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await deliverJob(pool as unknown as never, {
      jobId: row.id,
      specialistId: row.specialist_id,
      error: { error: { type: "upstream_error", message: "boom" } } as never,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.failed");
  });

  it("releaseClaim emits job.released with the reason in the payload", async () => {
    const row = rowAt({ status: "pending" });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await releaseClaim(pool as unknown as never, {
      jobId: row.id,
      specialistId: WORKER_ID,
      reason: "graceful shutdown",
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.released");
    const payload = payloadOf(env.auditInserts[0]);
    expect(payload.reason).toBe("graceful shutdown");
  });

  it("a wrong-specialist deliver emits NO audit (rowCount=0, nothing to attest)", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));

    await deliverJob(pool as unknown as never, {
      jobId: "00000000-0000-0000-0000-000000000001",
      specialistId: "00000000-0000-0000-0000-deadbeefdead",
      result: { id: "r" } as never,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(0);
  });
});

describe("§10 audit emits — sweepStale", () => {
  it("emits one job.abandoned per reposted lease (no claim_epoch in payload) and one job.expired per past-deadline row", async () => {
    const abandoned1 = rowAt({
      id: "00000000-0000-0000-0000-00000000aa01",
      status: "pending",
    });
    const abandoned2 = rowAt({
      id: "00000000-0000-0000-0000-00000000aa02",
      status: "pending",
    });
    const expired1 = rowAt({
      id: "00000000-0000-0000-0000-00000000ee01",
      status: "expired",
      // Past deadline so deadline_overran_by_ms is a sane non-negative number
      // (spec §10.9 — `job.expired` carries both the deadline and the overrun).
      deadline_at: new Date(Date.now() - 5_000),
    });

    const pool = new CapturingPool(({ text }) => {
      if (/UPDATE jobs/i.test(text) && /claim_expires_at\s*<\s*now\(\)/i.test(text)) {
        return { rows: [abandoned1, abandoned2], rowCount: 2 };
      }
      if (/UPDATE jobs/i.test(text) && /deadline_at\s*<\s*now\(\)/i.test(text)) {
        return { rows: [expired1], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await sweepStale(pool as unknown as never);

    const env = txEnvelope(pool);
    const abandonedEmits = env.auditInserts.filter((q) => eventTypeOf(q) === "job.abandoned");
    const expiredEmits = env.auditInserts.filter((q) => eventTypeOf(q) === "job.expired");
    expect(abandonedEmits.length).toBe(2);
    expect(expiredEmits.length).toBe(1);

    // job.abandoned payload should record lease_overran and the worker
    // specialist, but NOT claim_epoch (fencing is gone).
    for (const emit of abandonedEmits) {
      const payload = payloadOf(emit);
      expect(payload.lease_overran).toBe(true);
      expect(payload).toHaveProperty("worker_specialist_id");
      expect(payload).not.toHaveProperty("claim_epoch");
    }

    // job.expired payload should record the deadline AND the overrun (§10.9).
    for (const emit of expiredEmits) {
      const payload = payloadOf(emit);
      expect(payload).toHaveProperty("deadline_at");
      expect(typeof payload.deadline_overran_by_ms).toBe("number");
      expect(payload.deadline_overran_by_ms as number).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("§10 audit emits — cancelJob", () => {
  it("emits job.cancelled with the prior status in the payload", async () => {
    const pending = rowAt({ status: "cancelled" });
    const pool = new CapturingPool(({ text }) => {
      if (/^SELECT/i.test(text)) {
        return { rows: [rowAt({ status: "pending" })], rowCount: 1 };
      }
      if (/^UPDATE jobs/i.test(text)) {
        return { rows: [pending], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await cancelJob(pool as unknown as never, {
      jobId: pending.id,
      requesterSpecialistId: pending.caller_specialist_id,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.cancelled");
    const payload = payloadOf(env.auditInserts[0]);
    expect(payload.prior_status).toBe("pending");
  });

  it("idempotently emits NO audit on a re-cancel of an already-terminal job", async () => {
    const pool = new CapturingPool(({ text }) => {
      if (/^SELECT/i.test(text)) {
        return { rows: [rowAt({ status: "delivered" })], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await cancelJob(pool as unknown as never, {
      jobId: "00000000-0000-0000-0000-000000000001",
      requesterSpecialistId: "00000000-0000-0000-0000-000000000002",
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(0);
  });
});

describe("§10.2 same-tx invariant", () => {
  it("audit INSERT lands between BEGIN and COMMIT for fetchNext", async () => {
    const fetched = rowAt({ status: "in_progress" });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [fetched], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await fetchNext(pool as unknown as never, {
      specialistId: fetched.specialist_id,
      claimWindowMs: 30_000,
    });

    const beginIdx = pool.indexOfRegex(/^\s*BEGIN/i);
    const auditIdx = pool.indexOfRegex(/INSERT INTO audit_events/i);
    const commitIdx = pool.indexOfRegex(/^\s*COMMIT/i);

    expect(beginIdx, "BEGIN missing").toBeGreaterThanOrEqual(0);
    expect(auditIdx, "audit insert missing").toBeGreaterThan(beginIdx);
    expect(commitIdx, "COMMIT missing").toBeGreaterThan(auditIdx);
  });
});
