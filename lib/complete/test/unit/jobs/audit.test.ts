import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  postJob,
  claimNextJob,
  heartbeatClaim,
  deliverJob,
  releaseClaim,
  sweepStale,
  cancelJob,
  type JobRow,
} from "../../../src/jobs.js";
import { CapturingPool, type CapturedQuery } from "./_pool.js";

/**
 * §10 of lib/complete/spec/SPEC.md — audit_events ledger.
 *
 *   Every state transition is co-committed with one INSERT INTO
 *   audit_events row whose event_type matches the §10.1 vocabulary.
 *   §10.2 invariant: the audit insert and the state-change UPDATE
 *   live inside the same transaction. The tests below assert both.
 *
 * Each state-change function in src/jobs.ts goes through runInTx
 * (defined in src/audit.ts). The expected call shape per op is:
 *
 *   BEGIN
 *   UPDATE jobs SET ... RETURNING *      (or INSERT INTO jobs for postJob)
 *   INSERT INTO audit_events ...
 *   COMMIT
 *
 * The CapturingPool mock provides .connect() that returns a client
 * whose query() forwards to the same recording, so the BEGIN/COMMIT
 * envelope shows up alongside the inner statements.
 */

function rowAt(over: Partial<JobRow> = {}): JobRow {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    caller_specialist_id: "00000000-0000-0000-0000-000000000002",
    idempotency_key: null,
    request_hash: "h",
    request_json: {} as JobRow["request_json"],
    status: "claimed",
    claim_specialist_id: "00000000-0000-0000-0000-000000000003",
    claim_epoch: 1,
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
  // audit insert is parameterized: event_type is values[0].
  return audit.values[0] as string;
}

function payloadOf(audit: CapturedQuery): Record<string, unknown> {
  // Per src/audit.ts, payload jsonb is values[5].
  return audit.values[5] as Record<string, unknown>;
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
      idempotencyKey: null,
      request: { model: "x", messages: [] } as never,
      deadlineMs: 60_000,
    });

    const env = txEnvelope(pool);
    expect(env.beginIdx, "BEGIN missing").toBeGreaterThanOrEqual(0);
    expect(env.commitIdx, "COMMIT missing").toBeGreaterThan(env.beginIdx);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.submitted");
  });

  it("emits job.replayed when an idempotency key hits an existing row", async () => {
    const existing = rowAt({
      status: "delivered",
      idempotency_key: "ik-1",
      request_hash:
        // Mirror src/jobs.ts hashRequest so the (caller, key) hit lands
        // in the replay branch instead of the conflict branch.
        createHash("sha256")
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
      idempotencyKey: "ik-1",
      request: { model: "x", messages: [] } as never,
      deadlineMs: 60_000,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.replayed");
  });
});

describe("§10 audit emits — claimNextJob", () => {
  it("emits job.claimed with the new claim_epoch when a row is claimed", async () => {
    const claimed = rowAt({ status: "claimed", claim_epoch: 5 });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [claimed], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await claimNextJob(pool as unknown as never, {
      claimSpecialistId: claimed.claim_specialist_id!,
      claimWindowMs: 30_000,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.claimed");
    // claim_epoch in audit row matches the row's new epoch.
    expect(env.auditInserts[0].values[3]).toBe(5);
  });

  it("does NOT emit when there is no pending job to claim", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));

    await claimNextJob(pool as unknown as never, {
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimWindowMs: 30_000,
    });

    const env = txEnvelope(pool);
    // No audit row for a no-op claim.
    expect(env.auditInserts.length).toBe(0);
    // But the tx still opened+closed cleanly.
    expect(env.beginIdx).toBeGreaterThanOrEqual(0);
    expect(env.commitIdx).toBeGreaterThan(env.beginIdx);
  });
});

describe("§10 audit emits — heartbeatClaim / deliverJob / releaseClaim", () => {
  it("heartbeatClaim emits job.heartbeat with the new claim_expires_at", async () => {
    const row = rowAt({ status: "claimed", claim_epoch: 4 });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await heartbeatClaim(pool as unknown as never, {
      jobId: row.id,
      claimSpecialistId: row.claim_specialist_id!,
      claimEpoch: 4,
      claimWindowMs: 30_000,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.heartbeat");
    const payload = payloadOf(env.auditInserts[0]);
    expect(payload).toHaveProperty("new_claim_expires_at");
  });

  it("deliverJob(result) emits job.delivered", async () => {
    const row = rowAt({ status: "delivered", claim_epoch: 4 });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await deliverJob(pool as unknown as never, {
      jobId: row.id,
      claimSpecialistId: row.claim_specialist_id!,
      claimEpoch: 4,
      result: { id: "r" } as never,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.delivered");
  });

  it("deliverJob(error) emits job.failed", async () => {
    const row = rowAt({ status: "failed", claim_epoch: 4 });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await deliverJob(pool as unknown as never, {
      jobId: row.id,
      claimSpecialistId: row.claim_specialist_id!,
      claimEpoch: 4,
      error: { error: { type: "upstream_error", message: "boom" } } as never,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.failed");
  });

  it("releaseClaim emits job.released with the reason in the payload", async () => {
    const row = rowAt({ status: "pending", claim_epoch: 4 });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [row], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await releaseClaim(pool as unknown as never, {
      jobId: row.id,
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimEpoch: 4,
      reason: "graceful shutdown",
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(1);
    expect(eventTypeOf(env.auditInserts[0])).toBe("job.released");
    const payload = payloadOf(env.auditInserts[0]);
    expect(payload.reason).toBe("graceful shutdown");
  });

  it("a stale-epoch deliver emits NO audit (rowCount=0, nothing to attest)", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));

    await deliverJob(pool as unknown as never, {
      jobId: "00000000-0000-0000-0000-000000000001",
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimEpoch: 1, // stale
      result: { id: "r" } as never,
    });

    const env = txEnvelope(pool);
    expect(env.auditInserts.length).toBe(0);
  });
});

describe("§10 audit emits — sweepStale", () => {
  it("emits one job.abandoned per reposted lease and one job.expired per past-deadline row", async () => {
    const abandoned1 = rowAt({ id: "00000000-0000-0000-0000-00000000aa01", status: "pending", claim_epoch: 2 });
    const abandoned2 = rowAt({ id: "00000000-0000-0000-0000-00000000aa02", status: "pending", claim_epoch: 3 });
    const expired1 = rowAt({ id: "00000000-0000-0000-0000-00000000ee01", status: "expired" });

    let call = 0;
    const pool = new CapturingPool(({ text }) => {
      if (/UPDATE jobs/i.test(text) && /claim_expires_at\s*<\s*now\(\)/i.test(text)) {
        call++;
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
  it("audit INSERT lands between BEGIN and COMMIT for claim", async () => {
    const claimed = rowAt({ status: "claimed", claim_epoch: 1 });
    const pool = new CapturingPool(({ text }) =>
      /^UPDATE jobs/i.test(text)
        ? { rows: [claimed], rowCount: 1 }
        : { rows: [], rowCount: 0 },
    );

    await claimNextJob(pool as unknown as never, {
      claimSpecialistId: claimed.claim_specialist_id!,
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
