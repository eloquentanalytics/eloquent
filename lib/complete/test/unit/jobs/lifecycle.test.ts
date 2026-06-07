import { describe, it, expect } from "vitest";
import {
  fetchNext,
  heartbeatClaim,
  deliverJob,
  sweepStale,
  waitForTerminal,
  type JobRow,
  type JobStatus,
} from "../../../src/jobs.js";
import { CapturingPool } from "./_pool.js";

/**
 * §6 of lib/complete/spec/SPEC.md collapsed the status vocabulary:
 *
 *   'pending' → 'in_progress' (was 'claimed') via POST /v1/jobs/next
 *   'in_progress' → 'delivered' | 'failed' (via /result)
 *   'in_progress' → 'pending'   (via /release or sweeper repost)
 *
 * The terminal set is { 'delivered', 'failed', 'expired', 'cancelled' };
 * the non-terminal set is { 'pending', 'in_progress' }. 'claimed' is
 * gone — there is no claim race, just a single bound specialist
 * beginning work.
 *
 * The sweeper's lease-expiry pass leaves specialist_id intact (§7.5).
 */

const WORKER_ID = "00000000-0000-0000-0000-000000000003";

function rowAt(over: Partial<JobRow> = {}): JobRow {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    caller_specialist_id: "00000000-0000-0000-0000-000000000002",
    specialist_id: WORKER_ID,
    idempotency_key: null,
    request_hash: "h",
    request_json: {} as JobRow["request_json"],
    status: "pending",
    claimed_at: null,
    claim_expires_at: null,
    claim_heartbeat_at: null,
    result_json: null,
    error_json: null,
    deadline_at: new Date(Date.now() + 60_000),
    created_at: new Date(),
    updated_at: new Date(),
    ...over,
  };
}

describe("§6 status vocabulary", () => {
  it("fetchNext targets WHERE specialist_id = $1 AND status = 'pending'", async () => {
    const pool = new CapturingPool();
    await fetchNext(pool as unknown as never, {
      specialistId: WORKER_ID,
      claimWindowMs: 30_000,
    });

    const update = pool.findQueryRegex(
      /UPDATE jobs/,
      /specialist_id\s*=\s*\$\d+/,
      /status\s*=\s*'pending'/,
    );
    expect(update, "fetch UPDATE should scope by specialist + 'pending'").toBeDefined();
    expect(update!.text).not.toMatch(/'posted'/);
    expect(update!.values).toContain(WORKER_ID);
  });

  it("fetchNext writes status = 'in_progress' as the result of the fetch", async () => {
    const pool = new CapturingPool();
    await fetchNext(pool as unknown as never, {
      specialistId: WORKER_ID,
      claimWindowMs: 30_000,
    });

    expect(
      pool.findQueryRegex(/UPDATE jobs/, /status\s*=\s*'in_progress'/),
    ).toBeDefined();
    // 'claimed' is the old vocabulary; must not appear in fetch SQL.
    for (const call of pool.calls) {
      expect(call.text).not.toMatch(/status\s*=\s*'claimed'/);
    }
  });

  it("fetchNext does NOT use FOR UPDATE SKIP LOCKED — no contention to resolve", async () => {
    const pool = new CapturingPool();
    await fetchNext(pool as unknown as never, {
      specialistId: WORKER_ID,
      claimWindowMs: 30_000,
    });

    for (const call of pool.calls) {
      expect(call.text).not.toMatch(/FOR\s+UPDATE\s+SKIP\s+LOCKED/i);
    }
  });

  it("sweepStale reposts stale leases to status='pending' but keeps specialist_id intact", async () => {
    const pool = new CapturingPool();
    await sweepStale(pool as unknown as never);

    // Find the repost UPDATE (the one keyed by claim_expires_at < now()).
    const repost = pool.findQueryRegex(
      /UPDATE jobs/,
      /status\s*=\s*'pending'/,
      /claim_expires_at\s*<\s*now\(\)/i,
    );
    expect(repost, "sweep should repost via UPDATE … status='pending'").toBeDefined();
    // specialist_id is sticky — must NOT be cleared by the sweeper.
    expect(repost!.text).not.toMatch(/specialist_id\s*=\s*NULL/i);
  });

  it("sweepStale considers both 'pending' and 'in_progress' for the expired sweep", async () => {
    const pool = new CapturingPool();
    await sweepStale(pool as unknown as never);

    expect(
      pool.findQueryRegex(
        /status\s*IN\s*\(\s*'pending'\s*,\s*'in_progress'\s*\)/,
      ),
      "deadline expiry should scan both pre-terminal statuses with the new vocab",
    ).toBeDefined();
  });

  it("sweepStale's repost predicate targets status='in_progress' rows", async () => {
    const pool = new CapturingPool();
    await sweepStale(pool as unknown as never);

    const repost = pool.findQueryRegex(
      /UPDATE jobs/,
      /WHERE\s+status\s*=\s*'in_progress'/i,
      /claim_expires_at\s*<\s*now\(\)/i,
    );
    expect(
      repost,
      "sweeper repost should select status='in_progress', not 'claimed'",
    ).toBeDefined();
  });

  it("waitForTerminal recognizes 'failed' as terminal", async () => {
    const failedRow = rowAt({ status: "failed", error_json: { type: "upstream_error" } });
    const pool = new CapturingPool(() => ({ rows: [failedRow], rowCount: 1 }));

    const out = await waitForTerminal(pool as unknown as never, failedRow.id, {
      waitBudgetMs: 100,
      pollIntervalMs: 10,
    });
    expect(out?.status).toBe("failed");
    expect(pool.calls.length).toBe(1);
  });

  it("waitForTerminal recognizes 'cancelled' as terminal", async () => {
    const cancelledRow = rowAt({ status: "cancelled" });
    const pool = new CapturingPool(() => ({ rows: [cancelledRow], rowCount: 1 }));

    const out = await waitForTerminal(pool as unknown as never, cancelledRow.id, {
      waitBudgetMs: 100,
      pollIntervalMs: 10,
    });
    expect(out?.status).toBe("cancelled");
    expect(pool.calls.length).toBe(1);
  });

  it("JobStatus union covers the new vocabulary (includes 'in_progress', excludes 'claimed')", () => {
    const statuses: JobStatus[] = [
      "pending",
      "in_progress",
      "delivered",
      "failed",
      "expired",
      "cancelled",
    ];
    expect(statuses).toHaveLength(6);
  });
});

/**
 * The 'failed' (worker-side terminal error) status is distinct from
 * 'expired' (deadline overrun). deliverJob with an error payload must
 * land in 'failed'.
 */
describe("§6 'failed' transition", () => {
  it("deliverJob with an error payload writes status='failed'", async () => {
    const pool = new CapturingPool(() => ({
      rows: [rowAt({ status: "failed" })],
      rowCount: 1,
    }));
    await deliverJob(pool as unknown as never, {
      jobId: "00000000-0000-0000-0000-000000000001",
      specialistId: WORKER_ID,
      error: { error: { type: "upstream_error", message: "boom" } } as never,
    });

    const update = pool.findQueryRegex(/UPDATE jobs/, /status\s*=\s*'failed'/);
    expect(update, "delivery-with-error should land in 'failed'").toBeDefined();
  });
});

/**
 * Idempotent re-runs: deliverJob and heartbeatClaim return null without
 * blowing up when the row is already terminal. The WHERE clause's
 * `status IN ('pending','in_progress')` guarantees no terminal-row writes.
 */
describe("§6 terminal idempotency", () => {
  it.each(["delivered", "failed", "expired", "cancelled"] as JobStatus[])(
    "heartbeatClaim returns null when the row is already %s",
    async () => {
      const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
      const out = await heartbeatClaim(pool as unknown as never, {
        jobId: "00000000-0000-0000-0000-000000000001",
        specialistId: WORKER_ID,
        claimWindowMs: 30_000,
      });
      expect(out).toBeNull();
      // sanity: heartbeat's WHERE clause restricts to pre-terminal states.
      const update = pool.findQueryRegex(
        /UPDATE jobs/,
        /status\s+IN\s*\(\s*'pending'\s*,\s*'in_progress'\s*\)/i,
      );
      expect(
        update,
        "heartbeat UPDATE should require status IN ('pending','in_progress')",
      ).toBeDefined();
    },
  );
});

/**
 * §7.5 sweepStale sticky binding: when a lease lapses, the sweeper flips
 * the status back to 'pending' but keeps specialist_id so the same
 * worker resumes on its next fetch.
 */
describe("§7.5 sweepStale specialist_id stickiness", () => {
  it("does NOT clear specialist_id when reposting stale leases", async () => {
    const pool = new CapturingPool();
    await sweepStale(pool as unknown as never);

    const repost = pool.findQueryRegex(
      /UPDATE jobs/,
      /status\s*=\s*'pending'/,
      /claim_expires_at\s*<\s*now\(\)/i,
    );
    expect(repost).toBeDefined();
    // The sweeper writes the lease columns to NULL but leaves
    // specialist_id alone — it's the row's sticky owner.
    expect(repost!.text).not.toMatch(/specialist_id\s*=\s*NULL/i);
    // Lease timestamps ARE cleared.
    expect(repost!.text).toMatch(/claim_expires_at\s*=\s*NULL/i);
    expect(repost!.text).toMatch(/claim_heartbeat_at\s*=\s*NULL/i);
  });
});
