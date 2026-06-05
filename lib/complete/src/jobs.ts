import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { ChatCompletionRequest, ChatCompletionResponse } from "./types.js";

export type JobStatus =
  | "posted"
  | "claimed"
  | "delivered"
  | "expired"
  | "cancelled_by_requestor";

export interface JobRow {
  id: string;
  caller_specialist_id: string;
  idempotency_key: string | null;
  request_hash: string;
  request_json: ChatCompletionRequest;
  status: JobStatus;
  claim_specialist_id: string | null;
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

/**
 * Post a new job, or return the existing one if (caller, idempotency_key)
 * collides with a matching request_hash. Throws IdempotencyConflictError on
 * a key collision with a different request body.
 */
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
    if (row.status === "delivered" || row.status === "expired" ||
        row.status === "cancelled_by_requestor") {
      return row;
    }
    if (Date.now() >= deadline) return row;
    await new Promise((r) => setTimeout(r, opts.pollIntervalMs));
  }
}

/**
 * Atomically claim the oldest posted job, or null if none are available.
 * The lease expires at `now() + claimWindowMs` unless the claimer heartbeats
 * or delivers.
 */
export async function claimNextJob(
  pool: Pool,
  args: { claimSpecialistId: string; claimWindowMs: number },
): Promise<JobRow | null> {
  const expires = new Date(Date.now() + args.claimWindowMs);
  const res = await pool.query<JobRow>(
    `UPDATE jobs SET
       status = 'claimed',
       claim_specialist_id = $1,
       claimed_at = now(),
       claim_expires_at = $2,
       claim_heartbeat_at = now(),
       updated_at = now()
      WHERE id = (
        SELECT id FROM jobs
         WHERE status = 'posted'
         ORDER BY created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
      )
      RETURNING *`,
    [args.claimSpecialistId, expires],
  );
  return res.rows[0] ?? null;
}

export async function heartbeatClaim(
  pool: Pool,
  args: {
    jobId: string;
    claimSpecialistId: string;
    claimWindowMs: number;
  },
): Promise<JobRow | null> {
  const expires = new Date(Date.now() + args.claimWindowMs);
  const res = await pool.query<JobRow>(
    `UPDATE jobs SET
       claim_heartbeat_at = now(),
       claim_expires_at = $3,
       updated_at = now()
      WHERE id = $1
        AND status = 'claimed'
        AND claim_specialist_id = $2
      RETURNING *`,
    [args.jobId, args.claimSpecialistId, expires],
  );
  return res.rows[0] ?? null;
}

export async function deliverJob(
  pool: Pool,
  args: {
    jobId: string;
    claimSpecialistId: string;
    result: ChatCompletionResponse;
  },
): Promise<JobRow | null> {
  const res = await pool.query<JobRow>(
    `UPDATE jobs SET
       status = 'delivered',
       result_json = $3,
       updated_at = now()
      WHERE id = $1
        AND status = 'claimed'
        AND claim_specialist_id = $2
      RETURNING *`,
    [args.jobId, args.claimSpecialistId, args.result],
  );
  return res.rows[0] ?? null;
}

/**
 * Background sweeper: jobs whose claim has lapsed go back to 'posted';
 * jobs whose overall deadline has passed go to 'expired'.
 */
export async function sweepStale(pool: Pool): Promise<{
  reposted: number;
  expired: number;
}> {
  const reposted = await pool.query(
    `UPDATE jobs SET
       status = 'posted',
       claim_specialist_id = NULL,
       claimed_at = NULL,
       claim_expires_at = NULL,
       claim_heartbeat_at = NULL,
       updated_at = now()
      WHERE status = 'claimed'
        AND claim_expires_at < now()
        AND deadline_at >= now()`,
  );
  const expired = await pool.query(
    `UPDATE jobs SET
       status = 'expired',
       updated_at = now()
      WHERE status IN ('posted','claimed')
        AND deadline_at < now()`,
  );
  return {
    reposted: reposted.rowCount ?? 0,
    expired: expired.rowCount ?? 0,
  };
}
