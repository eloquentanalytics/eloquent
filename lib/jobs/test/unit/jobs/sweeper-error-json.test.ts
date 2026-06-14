import { describe, it, expect } from "vitest";
import { sweepStale, type JobRow } from "../../../src/jobs.js";
import { CapturingPool } from "./_pool.js";

/**
 * Trinity D5 (2026-06-11): the sweeper's `expired` UPDATE must also
 * set `error_json` to the timeout envelope. Without it, expired rows
 * have `status='expired'` and `error_json IS NULL`, which violates
 * the §2.17 jobs invariant
 *
 *   error_json IS NOT NULL ⇔ status IN ('failed','expired')
 *
 * Spec §7.5 mandates the exact envelope in the sweeper pseudocode:
 *
 *   error_json = '{"type":"timeout","message":"job deadline exceeded"}'::jsonb
 *
 * `lib/jobs/src/jobs-routes.ts` GET /v1/jobs/:id/result currently
 * masks this bug by synthesizing the envelope at read time, but the
 * row itself is wrong. This test pins the source of truth: the
 * UPDATE statement that flips status to 'expired' must also write
 * `error_json`.
 */

const WORKER_ID = "00000000-0000-0000-0000-000000000003";
const CALLER_ID = "00000000-0000-0000-0000-000000000002";

function rowAt(over: Partial<JobRow> = {}): JobRow {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    caller_specialist_id: CALLER_ID,
    specialist_id: WORKER_ID,
    idempotency_key: null,
    request_hash: "h",
    request_json: {} as JobRow["request_json"],
    status: "expired",
    claimed_at: null,
    claim_expires_at: null,
    claim_heartbeat_at: null,
    result_json: null,
    error_json: { type: "timeout", message: "job deadline exceeded" },
    deadline_at: new Date(Date.now() - 1_000),
    created_at: new Date(),
    updated_at: new Date(),
    ...over,
  };
}

describe("§7.5 / §2.17 — sweepStale expired UPDATE writes error_json", () => {
  it("the expire UPDATE statement contains an error_json clause with the timeout envelope", async () => {
    const expiredRow = rowAt({
      id: "00000000-0000-0000-0000-00000000ee01",
    });

    const pool = new CapturingPool(({ text }) => {
      // First UPDATE: lease repost — return nothing.
      if (/UPDATE jobs/i.test(text) && /claim_expires_at\s*<\s*now\(\)/i.test(text)) {
        return { rows: [], rowCount: 0 };
      }
      // Second UPDATE: expire — return one row.
      if (/UPDATE jobs/i.test(text) && /deadline_at\s*<\s*now\(\)/i.test(text)) {
        return { rows: [expiredRow], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await sweepStale(pool as unknown as never);

    const expireUpdate = pool.findQueryRegex(
      /UPDATE jobs/i,
      /status\s*=\s*'expired'/i,
      /deadline_at\s*<\s*now\(\)/i,
    );
    expect(expireUpdate, "expire UPDATE statement not found").toBeDefined();

    // The fix: the UPDATE must SET error_json to the §7.5 envelope.
    expect(expireUpdate!.text).toMatch(/error_json\s*=/i);
    expect(expireUpdate!.text).toMatch(/timeout/);
    expect(expireUpdate!.text).toMatch(/job deadline exceeded/);
  });

  it("the repost UPDATE statement does NOT touch error_json (only the expire UPDATE writes it)", async () => {
    const pool = new CapturingPool(() => ({ rows: [], rowCount: 0 }));

    await sweepStale(pool as unknown as never);

    const repostUpdate = pool.findQueryRegex(
      /UPDATE jobs/i,
      /status\s*=\s*'pending'/i,
      /claim_expires_at\s*<\s*now\(\)/i,
    );
    expect(repostUpdate, "repost UPDATE statement not found").toBeDefined();
    expect(repostUpdate!.text).not.toMatch(/error_json/i);
  });
});
