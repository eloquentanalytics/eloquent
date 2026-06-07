import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { ChatCompletionRequest, ChatCompletionResponse } from "./types.js";
import { runInTx, emitAudit, asPool, type Queryable } from "./audit.js";

/**
 * Status vocabulary aligned with lib/complete/spec/SPEC.md §6.
 *
 *   non-terminal: 'pending' | 'claimed'
 *   terminal:     'delivered' | 'failed' | 'expired' | 'cancelled'
 *
 * Pre-spec names ('posted', 'cancelled_by_requestor') are migrated to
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

/**
 * Optional correlation context threaded into every emitted audit row.
 * Callers (HTTP handlers, the sweeper) supply what they know.
 */
export interface AuditContext {
  correlationId?: string | null;
}

export async function postJob(
  pool: Pool,
  args: {
    callerSpecialistId: string;
    idempotencyKey: string | null;
    request: ChatCompletionRequest;
    deadlineMs: number;
  } & AuditContext,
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
      // Replay: emit job.replayed but don't insert. Audit lives in its
      // own one-statement tx; the read above is racy but the §5.3.1
      // contract treats the original row as authoritative either way.
      await runInTx(asPool(pool), (tx) =>
        emitAudit(tx, {
          event_type: "job.replayed",
          job_id: row.id,
          actor_specialist_id: args.callerSpecialistId,
          claim_epoch: null,
          correlation_id: args.correlationId ?? null,
          payload: {
            request_hash: requestHash,
            idempotency_key: args.idempotencyKey,
          },
        }),
      );
      return row;
    }
  }

  return runInTx(asPool(pool), async (tx) => {
    const inserted = await tx.query(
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
    const row = (inserted.rows as JobRow[])[0];
    await emitAudit(tx, {
      event_type: "job.submitted",
      job_id: row.id,
      actor_specialist_id: args.callerSpecialistId,
      claim_epoch: null,
      correlation_id: args.correlationId ?? null,
      payload: {
        request_hash: requestHash,
        idempotency_key: args.idempotencyKey,
        deadline_at: row.deadline_at,
        model_alias: (args.request as { model?: string }).model ?? null,
      },
    });
    return row;
  });
}

export async function getJob(pool: Pool, id: string): Promise<JobRow | null> {
  const res = await pool.query<JobRow>(`SELECT * FROM jobs WHERE id = $1`, [id]);
  return res.rows[0] ?? null;
}

/**
 * Block until the job reaches a terminal state or the wait budget
 * expires. Polls the DB at the configured interval. Returns the latest
 * row either way. Terminal set per spec §6:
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
 * subsequent heartbeat/deliver/release calls. Emits job.claimed.
 */
export async function claimNextJob(
  pool: Pool,
  args: { claimSpecialistId: string; claimWindowMs: number } & AuditContext,
): Promise<JobRow | null> {
  const expires = new Date(Date.now() + args.claimWindowMs);
  return runInTx(asPool(pool), async (tx) => {
    const res = await tx.query(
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
    const row = (res.rows as JobRow[])[0] ?? null;
    if (row) {
      await emitAudit(tx, {
        event_type: "job.claimed",
        job_id: row.id,
        actor_specialist_id: args.claimSpecialistId,
        claim_epoch: row.claim_epoch,
        correlation_id: args.correlationId ?? null,
        payload: {
          claim_window_ms: args.claimWindowMs,
          claim_expires_at: row.claim_expires_at,
        },
      });
    }
    return row;
  });
}

/**
 * §5.5 / §7.3 heartbeat. Extends the lease iff the caller still holds
 * the matching `claim_epoch`. A stale fencing token returns null and
 * emits no audit (nothing happened).
 */
export async function heartbeatClaim(
  pool: Pool,
  args: {
    jobId: string;
    claimSpecialistId: string;
    claimEpoch: number;
    claimWindowMs: number;
  } & AuditContext,
): Promise<JobRow | null> {
  const expires = new Date(Date.now() + args.claimWindowMs);
  return runInTx(asPool(pool), async (tx) => {
    const res = await tx.query(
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
    const row = (res.rows as JobRow[])[0] ?? null;
    if (row) {
      await emitAudit(tx, {
        event_type: "job.heartbeat",
        job_id: row.id,
        actor_specialist_id: args.claimSpecialistId,
        claim_epoch: row.claim_epoch,
        correlation_id: args.correlationId ?? null,
        payload: { new_claim_expires_at: row.claim_expires_at },
      });
    }
    return row;
  });
}

/**
 * §5.6 deliver. Discriminated by `result` vs. `error`. Same fencing
 * token rule as heartbeat; a stale token means rowCount=0 and no audit.
 */
export async function deliverJob(
  pool: Pool,
  args:
    | ({
        jobId: string;
        claimSpecialistId: string;
        claimEpoch: number;
        result: ChatCompletionResponse;
      } & AuditContext)
    | ({
        jobId: string;
        claimSpecialistId: string;
        claimEpoch: number;
        error: Record<string, unknown>;
      } & AuditContext),
): Promise<JobRow | null> {
  return runInTx(asPool(pool), async (tx) => {
    if ("result" in args) {
      const res = await tx.query(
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
      const row = (res.rows as JobRow[])[0] ?? null;
      if (row) {
        await emitAudit(tx, {
          event_type: "job.delivered",
          job_id: row.id,
          actor_specialist_id: args.claimSpecialistId,
          claim_epoch: row.claim_epoch,
          correlation_id: args.correlationId ?? null,
          payload: {
            finish_reason:
              (args.result as { choices?: Array<{ finish_reason?: string }> })
                .choices?.[0]?.finish_reason ?? null,
            usage: (args.result as { usage?: unknown }).usage ?? null,
          },
        });
      }
      return row;
    }

    const res = await tx.query(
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
    const row = (res.rows as JobRow[])[0] ?? null;
    if (row) {
      const err = (args.error as { error?: { type?: unknown; message?: unknown } })
        .error;
      await emitAudit(tx, {
        event_type: "job.failed",
        job_id: row.id,
        actor_specialist_id: args.claimSpecialistId,
        claim_epoch: row.claim_epoch,
        correlation_id: args.correlationId ?? null,
        payload: {
          error_type: typeof err?.type === "string" ? err.type : null,
          error_message: typeof err?.message === "string" ? err.message : null,
        },
      });
    }
    return row;
  });
}

/**
 * §5.7 voluntary release. Returns a claimed job to 'pending' iff the
 * caller still holds the matching `claim_epoch`. Emits job.released
 * with the worker-supplied reason.
 */
export async function releaseClaim(
  pool: Pool,
  args: {
    jobId: string;
    claimSpecialistId: string;
    claimEpoch: number;
    reason: string;
  } & AuditContext,
): Promise<JobRow | null> {
  return runInTx(asPool(pool), async (tx) => {
    const res = await tx.query(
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
    const row = (res.rows as JobRow[])[0] ?? null;
    if (row) {
      await emitAudit(tx, {
        event_type: "job.released",
        job_id: row.id,
        actor_specialist_id: args.claimSpecialistId,
        claim_epoch: args.claimEpoch,
        correlation_id: args.correlationId ?? null,
        payload: { reason: args.reason },
      });
    }
    return row;
  });
}

/**
 * §5.10 caller-initiated cancel. Pending or claimed → 'cancelled'.
 * Already-terminal rows are an idempotent no-op (no audit).
 *
 * The worker holding the lease (if any) discovers the cancel at its
 * next heartbeat via the status check — claim_epoch on the row is
 * unchanged but status='cancelled' fails the WHERE clause.
 */
export async function cancelJob(
  pool: Pool,
  args: {
    jobId: string;
    requesterSpecialistId: string;
  } & AuditContext,
): Promise<JobRow | null> {
  return runInTx(asPool(pool), async (tx) => {
    const existing = await tx.query(
      `SELECT * FROM jobs WHERE id = $1`,
      [args.jobId],
    );
    const prior = (existing.rows as JobRow[])[0] ?? null;
    if (!prior) return null;
    if (prior.status !== "pending" && prior.status !== "claimed") {
      // Terminal — idempotent no-op, no audit.
      return prior;
    }
    const res = await tx.query(
      `UPDATE jobs SET
         status     = 'cancelled',
         updated_at = now()
        WHERE id = $1
          AND status IN ('pending','claimed')
        RETURNING *`,
      [args.jobId],
    );
    const row = (res.rows as JobRow[])[0] ?? null;
    if (row) {
      await emitAudit(tx, {
        event_type: "job.cancelled",
        job_id: row.id,
        actor_specialist_id: args.requesterSpecialistId,
        claim_epoch: null,
        correlation_id: args.correlationId ?? null,
        payload: { prior_status: prior.status },
      });
    }
    return row;
  });
}

/**
 * §7.5 sweeper. Two passes:
 *   1. Lease-expiry: reposts 'claimed' rows whose lease has lapsed
 *      back to 'pending' so a fresh worker can pick them up.
 *   2. Deadline-expiry: moves over-deadline rows to terminal 'expired'.
 *
 * Both passes emit one audit row per affected job. UPDATE … RETURNING
 * gives us the affected row IDs and (for the reposted pass) the
 * worker-specialist that lost the lease, so audit attribution is
 * preserved.
 */
export async function sweepStale(
  pool: Pool,
  ctx?: AuditContext,
): Promise<{ reposted: number; expired: number }> {
  return runInTx(asPool(pool), async (tx) => {
    const repostedRes = await tx.query(
      `UPDATE jobs SET
         status              = 'pending',
         claim_specialist_id = NULL,
         claim_expires_at    = NULL,
         claim_heartbeat_at  = NULL,
         updated_at          = now()
        WHERE status = 'claimed'
          AND claim_expires_at < now()
          AND deadline_at >= now()
        RETURNING id, claim_epoch, claim_expires_at, claim_specialist_id`,
    );
    type RepostedRow = {
      id: string;
      claim_epoch: number;
      claim_expires_at: Date | null;
      claim_specialist_id: string | null;
    };
    for (const row of repostedRes.rows as RepostedRow[]) {
      await emitAudit(tx, {
        event_type: "job.abandoned",
        job_id: row.id,
        actor_specialist_id: row.claim_specialist_id ?? null,
        claim_epoch: row.claim_epoch,
        correlation_id: ctx?.correlationId ?? null,
        payload: { lease_overran: true },
      });
    }

    const expiredRes = await tx.query(
      `UPDATE jobs SET
         status     = 'expired',
         updated_at = now()
        WHERE status     IN ('pending','claimed')
          AND deadline_at < now()
        RETURNING id, deadline_at`,
    );
    type ExpiredRow = { id: string; deadline_at: Date };
    for (const row of expiredRes.rows as ExpiredRow[]) {
      await emitAudit(tx, {
        event_type: "job.expired",
        job_id: row.id,
        actor_specialist_id: null,
        claim_epoch: null,
        correlation_id: ctx?.correlationId ?? null,
        payload: { deadline_at: row.deadline_at },
      });
    }

    return {
      reposted: repostedRes.rowCount ?? 0,
      expired: expiredRes.rowCount ?? 0,
    };
  });
}

export { runInTx, emitAudit };
export type { Queryable };
