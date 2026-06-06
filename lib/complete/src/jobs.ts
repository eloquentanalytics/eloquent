import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { ChatCompletionRequest, ChatCompletionResponse } from "./types.js";

/**
 * Status vocabulary aligned with lib/complete/spec/SPEC.md §6.
 *
 *   non-terminal: 'pending' | 'claimed'
 *   terminal:     'delivered' | 'failed' | 'expired' | 'cancelled'
 *
 * The pre-spec names ('posted', 'cancelled_by_requestor') are migrated to
 * the new values by ensureSchema().
 */
export type JobStatus =
  | "pending"
  | "claimed"
  | "delivered"
  | "failed"
  | "expired"
  | "cancelled";

export interface JobRow {
  id: string;
  caller_specialist_id: string;
  idempotency_key: string | null;
  request_hash: string;
  request_json: ChatCompletionRequest;
  status: JobStatus;
  claim_specialist_id: string | null;
  /** §7.2 fencing token. Incremented on every successful claim. */
  claim_epoch: number;
  claimed_at: Date | null;
  claim_expires_at: Date | null;
  claim_heartbeat_at: Date | null;
  result_json: ChatCompletionResponse | null;
  error_json: Record<string, unknown> | null;
  deadline_at: Date;
  created_at: Date;
  updated_at: Date;
}

export class IdempotencyConflictError extends Error {
  constructor() {
    super("Idempotency-Key already used with a different request body");
    this.name = "IdempotencyConflictError";
  }
}

export function hashRequest(request: ChatCompletionRequest): string {
  const canonical = JSON.stringify(request, Object.keys(request).sort());
  return createHash("sha256").update(canonical).digest("hex");
}

export async function postJob(
  pool: Pool,
  args: {
    callerSpecialistId: string;
    idempotencyKey: string | null;
    request: ChatCompletionRequest;
    deadlineMs: number;
  },
): Promise<JobRow> {
  const requestHash = hashRequest(args.request);
  const deadline = new Date(Date.now() + args.deadlineMs);

  if (args.idempotencyKey) {
    const existing = await pool.query<JobRow>(
      `SELECT * FROM jobs
        WHERE caller_specialist_id = $1 AND idempotency_key = $2`,
      [args.callerSpecialistId, args.idempotencyKey],
    );
    if (existing.rows.length > 0) {
      const row = existing.rows[0];
      if (row.request_hash !== requestHash) throw new IdempotencyConflictError();
      return row;
    }
  }

  const inserted = await pool.query<JobRow>(
    `INSERT INTO jobs
       (caller_specialist_id, idempotency_key, request_hash, request_json, deadline_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [
      args.callerSpecialistId,
      args.idempotencyKey,
      requestHash,
      args.request,
      deadline,
    ],
  );
  return inserted.rows[0];
}

export async function getJob(pool: Pool, id: string): Promise<JobRow | null> {
  const res = await pool.query<JobRow>(`SELECT * FROM jobs WHERE id = $1`, [id]);
  return res.rows[0] ?? null;
}

/**
 * Block until the job reaches a terminal state or the wait budget expires.
 * Polls the DB at the configured interval. Returns the latest row either way.
 *
 * Terminal set per spec §6:
 *   'delivered' | 'failed' | 'expired' | 'cancelled'
 */
export async function waitForTerminal(
  pool: Pool,
  id: string,
  opts: { waitBudgetMs: number; pollIntervalMs: number },
): Promise<JobRow | null> {
  const deadline = Date.now() + opts.waitBudgetMs;
  for (;;) {
    const row = await getJob(pool, id);
    if (!row) return null;
    if (
      row.status === "delivered" ||
      row.status === "failed" ||
      row.status === "expired" ||
      row.status === "cancelled"
    ) {
      return row;
    }
    if (Date.now() >= deadline) return row;
    await new Promise((r) => setTimeout(r, opts.pollIntervalMs));
  }
}

/**
 * §7.1 atomic claim. Selects the oldest pending row via FOR UPDATE SKIP
 * LOCKED, marks it 'claimed' for `claimSpecialistId`, and increments
 * `claim_epoch` — the fencing token (§7.2) the caller must echo on
 * subsequent heartbeat/deliver/release calls.
 */
export async function claimNextJob(
  pool: Pool,
  args: { claimSpecialistId: string; claimWindowMs: number },
): Promise<JobRow | null> {
  const expires = new Date(Date.now() + args.claimWindowMs);
  const res = await pool.query<JobRow>(
    `UPDATE jobs SET
       status              = 'claimed',
       claim_specialist_id = $1,
       claim_epoch         = claim_epoch + 1,
       claimed_at          = now(),
       claim_expires_at    = $2,
       claim_heartbeat_at  = now(),
       updated_at          = now()
      WHERE id = (
        SELECT id FROM jobs
         WHERE status = 'pending'
         ORDER BY created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
      )
      RETURNING *`,
    [args.claimSpecialistId, expires],
  );
  return res.rows[0] ?? null;
}

/**
 * §5.5 / §7.3 heartbeat. Extends the lease iff the caller still holds
 * the matching `claim_epoch`. A stale fencing token returns null.
 */
export async function heartbeatClaim(
  pool: Pool,
  args: {
    jobId: string;
    claimSpecialistId: string;
    claimEpoch: number;
    claimWindowMs: number;
  },
): Promise<JobRow | null> {
  const expires = new Date(Date.now() + args.claimWindowMs);
  const res = await pool.query<JobRow>(
    `UPDATE jobs SET
       claim_heartbeat_at = now(),
       claim_expires_at = $4,
       updated_at = now()
      WHERE id = $1
        AND status = 'claimed'
        AND claim_specialist_id = $2
        AND claim_epoch = $3
      RETURNING *`,
    [args.jobId, args.claimSpecialistId, args.claimEpoch, expires],
  );
  return res.rows[0] ?? null;
}

/**
 * §5.6 deliver. Discriminated by `result` vs. `error`:
 *   - `{ result }` → status='delivered', result_json=result.
 *   - `{ error  }` → status='failed', error_json=error.
 *
 * In both branches the WHERE clause requires the caller's `claim_epoch`
 * to match — a stale fencing token returns null and the result is
 * discarded.
 */
export async function deliverJob(
  pool: Pool,
  args:
    | {
        jobId: string;
        claimSpecialistId: string;
        claimEpoch: number;
        result: ChatCompletionResponse;
      }
    | {
        jobId: string;
        claimSpecialistId: string;
        claimEpoch: number;
        error: Record<string, unknown>;
      },
): Promise<JobRow | null> {
  if ("result" in args) {
    const res = await pool.query<JobRow>(
      `UPDATE jobs SET
         status      = 'delivered',
         result_json = $4,
         updated_at  = now()
        WHERE id = $1
          AND status = 'claimed'
          AND claim_specialist_id = $2
          AND claim_epoch = $3
        RETURNING *`,
      [args.jobId, args.claimSpecialistId, args.claimEpoch, args.result],
    );
    return res.rows[0] ?? null;
  }

  const res = await pool.query<JobRow>(
    `UPDATE jobs SET
       status     = 'failed',
       error_json = $4,
       updated_at = now()
      WHERE id = $1
        AND status = 'claimed'
        AND claim_specialist_id = $2
        AND claim_epoch = $3
      RETURNING *`,
    [args.jobId, args.claimSpecialistId, args.claimEpoch, args.error],
  );
  return res.rows[0] ?? null;
}

/**
 * §5.7 voluntary release. Returns a claimed job to 'pending' iff the
 * caller still holds the matching `claim_epoch`. A stale fencing token
 * returns null (the release was rejected).
 *
 * `reason` is for audit/log emission; it is not persisted on the jobs row.
 */
export async function releaseClaim(
  pool: Pool,
  args: {
    jobId: string;
    claimSpecialistId: string;
    claimEpoch: number;
    reason: string;
  },
): Promise<JobRow | null> {
  void args.reason; // currently observed only via audit emit (task 34).
  const res = await pool.query<JobRow>(
    `UPDATE jobs SET
       status              = 'pending',
       claim_specialist_id = NULL,
       claim_expires_at    = NULL,
       claim_heartbeat_at  = NULL,
       updated_at          = now()
      WHERE id = $1
        AND status = 'claimed'
        AND claim_specialist_id = $2
        AND claim_epoch = $3
      RETURNING *`,
    [args.jobId, args.claimSpecialistId, args.claimEpoch],
  );
  return res.rows[0] ?? null;
}

/**
 * §7.5 sweeper. Two passes:
 *   1. Lease-expiry: reposts 'claimed' rows whose lease has lapsed
 *      back to 'pending' so a fresh worker can pick them up.
 *   2. Deadline-expiry: moves over-deadline rows to terminal 'expired'.
 *
 * Audit emits (job.abandoned, job.expired) follow in task 34.
 */
export async function sweepStale(pool: Pool): Promise<{
  reposted: number;
  expired: number;
}> {
  const reposted = await pool.query(
    `UPDATE jobs SET
       status              = 'pending',
       claim_specialist_id = NULL,
       claim_expires_at    = NULL,
       claim_heartbeat_at  = NULL,
       updated_at          = now()
      WHERE status = 'claimed'
        AND claim_expires_at < now()
        AND deadline_at >= now()`,
  );
  const expired = await pool.query(
    `UPDATE jobs SET
       status     = 'expired',
       updated_at = now()
      WHERE status     IN ('pending','claimed')
        AND deadline_at < now()`,
  );
  return {
    reposted: reposted.rowCount ?? 0,
    expired: expired.rowCount ?? 0,
  };
}
