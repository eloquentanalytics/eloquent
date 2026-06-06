import { describe, it, expect } from "vitest";
import {
  claimNextJob,
  heartbeatClaim,
  deliverJob,
  sweepStale,
  waitForTerminal,
  type JobRow,
  type JobStatus,
} from "../../../src/jobs.js";

/**
 * §6 of lib/complete/spec/SPEC.md renames the status vocabulary:
 *
 *   'posted'                 → 'pending'
 *   'cancelled_by_requestor' → 'cancelled'
 *   (new)                    → 'failed'   (terminal worker-error state,
 *                                          distinct from 'expired')
 *
 * The new terminal set is { 'delivered', 'failed', 'expired', 'cancelled' }.
 * The new non-terminal set is { 'pending', 'claimed' }.
 *
 * These tests assert the new vocabulary at the JS/SQL boundary:
 *   - SQL emitted by claimNextJob/sweepStale must reference 'pending'.
 *   - waitForTerminal must treat 'failed' and 'cancelled' as terminal.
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

  /** First captured query whose SQL contains every fragment in `needles`. */
  findQuery(...needles: string[]): CapturedQuery | undefined {
    return this.calls.find((q) => needles.every((n) => q.text.includes(n)));
  }

  /**
   * Regex-based finder. More tolerant than findQuery because src SQL
   * uses variable column-alignment whitespace.
   */
  findQueryRegex(...patterns: RegExp[]): CapturedQuery | undefined {
    return this.calls.find((q) => patterns.every((p) => p.test(q.text)));
  }
}

function rowAt(over: Partial<JobRow> = {}): JobRow {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    caller_specialist_id: "00000000-0000-0000-0000-000000000002",
    idempotency_key: null,
    request_hash: "h",
    request_json: {} as JobRow["request_json"],
    status: "pending",
    claim_specialist_id: null,
    claim_epoch: 0,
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
  it("claimNextJob targets WHERE status = 'pending'", async () => {
    const pool = new CapturingPool();
    await claimNextJob(pool as unknown as never, {
      claimSpecialistId: "00000000-0000-0000-0000-000000000002",
      claimWindowMs: 30_000,
    });

    const update = pool.findQueryRegex(/UPDATE jobs/, /status\s*=\s*'pending'/);
    expect(update, "claim UPDATE should select rows in 'pending' status").toBeDefined();
    expect(update!.text).not.toMatch(/'posted'/);
  });

  it("claimNextJob writes status = 'claimed' as the result of the lease grant", async () => {
    const pool = new CapturingPool();
    await claimNextJob(pool as unknown as never, {
      claimSpecialistId: "00000000-0000-0000-0000-000000000002",
      claimWindowMs: 30_000,
    });

    expect(
      pool.findQueryRegex(/UPDATE jobs/, /status\s*=\s*'claimed'/),
    ).toBeDefined();
  });

  it("sweepStale reposts stale claims to status = 'pending', not 'posted'", async () => {
    const pool = new CapturingPool();
    await sweepStale(pool as unknown as never);

    expect(
      pool.findQueryRegex(/status\s*=\s*'pending'/),
      "sweep should write 'pending' (not 'posted')",
    ).toBeDefined();
    for (const call of pool.calls) {
      expect(call.text).not.toMatch(/'posted'/);
    }
  });

  it("sweepStale considers both 'pending' and 'claimed' for the expired sweep", async () => {
    const pool = new CapturingPool();
    await sweepStale(pool as unknown as never);

    expect(
      pool.findQueryRegex(/status\s*IN\s*\(\s*'pending'\s*,\s*'claimed'\s*\)/),
      "deadline-based expiry should scan both pre-terminal statuses with the new vocabulary",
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
    // single SELECT, no busy-loop:
    expect(pool.calls.length).toBe(1);
  });

  it("waitForTerminal recognizes 'cancelled' as terminal (not 'cancelled_by_requestor')", async () => {
    const cancelledRow = rowAt({ status: "cancelled" });
    const pool = new CapturingPool(() => ({ rows: [cancelledRow], rowCount: 1 }));

    const out = await waitForTerminal(pool as unknown as never, cancelledRow.id, {
      waitBudgetMs: 100,
      pollIntervalMs: 10,
    });
    expect(out?.status).toBe("cancelled");
    expect(pool.calls.length).toBe(1);
  });

  it("JobStatus union covers the new vocabulary", () => {
    // Compile-time check: assigning each spec'd status to JobStatus must
    // succeed. If any of these names changes back to the old vocab, this
    // file stops compiling.
    const statuses: JobStatus[] = [
      "pending",
      "claimed",
      "delivered",
      "failed",
      "expired",
      "cancelled",
    ];
    expect(statuses).toHaveLength(6);
  });
});

/**
 * The spec's new `'failed'` status (worker-side terminal error) is distinct
 * from `'expired'` (deadline overrun). deliverJob must accept an error
 * payload that lands in `'failed'`, not in `'expired'`.
 */
describe("§6 'failed' transition", () => {
  it("deliverJob with an error payload writes status='failed'", async () => {
    const pool = new CapturingPool(() => ({ rows: [rowAt({ status: "failed" })], rowCount: 1 }));
    await deliverJob(pool as unknown as never, {
      jobId: "00000000-0000-0000-0000-000000000001",
      claimSpecialistId: "00000000-0000-0000-0000-000000000002",
      claimEpoch: 1,
      error: { error: { type: "upstream_error", message: "boom" } } as never,
    });

    const update = pool.findQueryRegex(/UPDATE jobs/, /status\s*=\s*'failed'/);
    expect(update, "delivery-with-error should land in 'failed'").toBeDefined();
  });
});

/**
 * Idempotent re-runs: deliverJob and heartbeatClaim must not blow up when
 * called against a row whose status is already terminal — they return null
 * (no row matched) and let the caller decide. Test that 'failed' and
 * 'cancelled' both behave the same way as 'delivered' in this respect.
 */
describe("§6 terminal idempotency", () => {
  it.each(["delivered", "failed", "expired", "cancelled"] as JobStatus[])(
    "heartbeatClaim returns null when the row is already %s",
    async (status) => {
      const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));
      const out = await heartbeatClaim(pool as unknown as never, {
        jobId: "00000000-0000-0000-0000-000000000001",
        claimSpecialistId: "00000000-0000-0000-0000-000000000002",
        claimEpoch: 1,
        claimWindowMs: 30_000,
      });
      expect(out).toBeNull();
      // sanity: the predicate `status = 'claimed'` is what guarantees
      // a terminal row doesn't match. Test that the WHERE clause names it.
      const call = pool.calls.at(-1);
      expect(call?.text).toMatch(/status\s*=\s*'claimed'/);
    },
  );
});
