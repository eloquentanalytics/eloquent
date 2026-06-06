import { describe, it, expect } from "vitest";
import {
  claimNextJob,
  heartbeatClaim,
  deliverJob,
  releaseClaim,
  type JobRow,
} from "../../../src/jobs.js";

/**
 * §7.2 of lib/complete/spec/SPEC.md: claim_epoch is the fencing token.
 *
 *   - claimNextJob's UPDATE increments claim_epoch by 1 and returns the
 *     new value to the caller.
 *   - heartbeatClaim, deliverJob, releaseClaim all require the worker
 *     to echo the claim_epoch they got at claim time. A WHERE-clause
 *     mismatch (stale token) returns null (no row updated).
 *   - This prevents a stalled worker's late delivery from overwriting a
 *     fresh claim by a different worker.
 *
 * Tests pin the SQL invariants and the function signatures. The real
 * concurrency safety is verified separately by an integration test
 * against a live Postgres in test/integration/jobs/.
 */

interface CapturedQuery {
  text: string;
  values: readonly unknown[];
}

class CapturingPool {
  readonly calls: CapturedQuery[] = [];
  private readonly responder: (q: CapturedQuery) => { rows: unknown[]; rowCount?: number };

  constructor(responder?: (q: CapturedQuery) => { rows: unknown[]; rowCount?: number }) {
    this.responder = responder ?? (() => ({ rows: [], rowCount: 0 }));
  }

  async query(text: string, values: readonly unknown[] = []) {
    const q: CapturedQuery = { text, values };
    this.calls.push(q);
    return this.responder(q);
  }

  lastQuery(): CapturedQuery {
    const q = this.calls.at(-1);
    if (!q) throw new Error("no query captured");
    return q;
  }
}

function freshRow(over: Partial<JobRow> = {}): JobRow {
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

describe("§7.2 claim_epoch fencing token", () => {
  it("claimNextJob increments claim_epoch in the UPDATE", async () => {
    const pool = new CapturingPool();
    await claimNextJob(pool as unknown as never, {
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimWindowMs: 30_000,
    });

    const update = pool.lastQuery();
    expect(update.text).toMatch(/claim_epoch\s*=\s*claim_epoch\s*\+\s*1/);
  });

  it("claimNextJob returns the new claim_epoch on the row", async () => {
    const pool = new CapturingPool(() => ({
      rows: [freshRow({ claim_epoch: 7 })],
      rowCount: 1,
    }));

    const claim = await claimNextJob(pool as unknown as never, {
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimWindowMs: 30_000,
    });
    expect(claim?.claim_epoch).toBe(7);
  });

  it("heartbeatClaim requires claimEpoch in its WHERE clause", async () => {
    const pool = new CapturingPool();
    await heartbeatClaim(pool as unknown as never, {
      jobId: "00000000-0000-0000-0000-000000000001",
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimEpoch: 4,
      claimWindowMs: 30_000,
    });

    const q = pool.lastQuery();
    expect(q.text).toMatch(/claim_epoch\s*=\s*\$\d+/);
    expect(q.values).toContain(4);
  });

  it("heartbeatClaim with a stale epoch returns null (no row matched)", async () => {
    // Simulate the WHERE mismatch by returning rowCount=0.
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));

    const out = await heartbeatClaim(pool as unknown as never, {
      jobId: "00000000-0000-0000-0000-000000000001",
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimEpoch: 1, // stale; current row is on a higher epoch
      claimWindowMs: 30_000,
    });

    expect(out).toBeNull();
  });

  it("deliverJob requires claimEpoch in its WHERE clause", async () => {
    const pool = new CapturingPool();
    await deliverJob(pool as unknown as never, {
      jobId: "00000000-0000-0000-0000-000000000001",
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimEpoch: 4,
      result: { id: "r" } as never,
    });

    const q = pool.lastQuery();
    expect(q.text).toMatch(/claim_epoch\s*=\s*\$\d+/);
    expect(q.values).toContain(4);
  });

  it("deliverJob with a stale epoch returns null (stale fencing token rejected)", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));

    const out = await deliverJob(pool as unknown as never, {
      jobId: "00000000-0000-0000-0000-000000000001",
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimEpoch: 1, // stale
      result: { id: "r" } as never,
    });

    expect(out).toBeNull();
  });

  it("releaseClaim exists, requires claimEpoch, and transitions claimed → pending", async () => {
    const pool = new CapturingPool();
    await releaseClaim(pool as unknown as never, {
      jobId: "00000000-0000-0000-0000-000000000001",
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimEpoch: 4,
      reason: "worker shutting down",
    });

    const q = pool.lastQuery();
    expect(q.text).toMatch(/UPDATE jobs/);
    expect(q.text).toMatch(/status\s*=\s*'pending'/);
    expect(q.text).toMatch(/claim_epoch\s*=\s*\$\d+/);
    expect(q.text).toMatch(/claim_specialist_id\s*=\s*NULL/);
    expect(q.values).toContain(4);
  });

  it("releaseClaim with a stale epoch returns null (release was rejected)", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));

    const out = await releaseClaim(pool as unknown as never, {
      jobId: "00000000-0000-0000-0000-000000000001",
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimEpoch: 1,
      reason: "stale",
    });

    expect(out).toBeNull();
  });
});

/**
 * One sanity property: the epoch value is the same on the returned row
 * as it is in the response sent to the worker. (This is the value the
 * worker will echo back on heartbeat/deliver/release.)
 */
describe("§7.2 claim_epoch propagation", () => {
  it("the row returned by claimNextJob exposes claim_epoch verbatim", async () => {
    const pool = new CapturingPool(() => ({
      rows: [freshRow({ claim_epoch: 42 })],
      rowCount: 1,
    }));

    const claim = await claimNextJob(pool as unknown as never, {
      claimSpecialistId: "00000000-0000-0000-0000-000000000003",
      claimWindowMs: 30_000,
    });

    expect(claim).not.toBeNull();
    // Both the column and the JS-side mirror must carry the same value.
    expect(claim!.claim_epoch).toBe(42);
  });
});
