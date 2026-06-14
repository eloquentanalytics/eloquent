import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { ChatCompletionRequest, ChatCompletionResponse } from "./types.js";
import { runInTx, emitAudit, asPool, type Queryable } from "./audit.js";

/**
 * Status vocabulary aligned with lib/jobs/spec/SPEC.md §6 after the
 * task-42 1:1 collapse.
 *
 *   non-terminal: 'pending' | 'in_progress'
 *   terminal:     'delivered' | 'failed' | 'expired' | 'cancelled'
 *
 * The pre-task-42 status 'claimed' is renamed to 'in_progress'.
 * Pre-spec names ('posted', 'cancelled_by_requestor') are migrated by
 * ensureSchema().
 */
export type JobStatus =
  | "pending"
  | "in_progress"
  | "delivered"
  | "failed"
  | "expired"
  | "cancelled";

export interface JobRow {
  id: string;
  caller_specialist_id: string;
  /**
   * §2.2 sticky worker binding. Set at INSERT, never reset. The sweeper
   * (§7.5) clears the lease timestamps but leaves this column intact so
   * the same worker resumes on its next POST /v1/jobs/next.
   */
  specialist_id: string;
  idempotency_key: string | null;
  request_hash: string;
  request_json: ChatCompletionRequest;
  status: JobStatus;
  claimed_at: Date | null;
  /** Lease deadline. Liveness only, not concurrency control. */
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

/**
 * §5.3 — the spec'd service-side ceiling on caller-supplied `deadline_ms`.
 * The effective deadline is `min(body.deadline_ms ?? deps default,
 * JOB_MAX_DEADLINE_MS)`. Currently 3_600_000 ms (one hour).
 *
 * Lives in jobs.ts because it is a property of the row's lifecycle, not
 * of the HTTP routes that surface it. Routes and the sync facade
 * import this constant rather than redefining it.
 */
export const JOB_MAX_DEADLINE_MS = 3_600_000;

/**
 * `postJob` outcome envelope — distinguishes a fresh insert from an
 * idempotency replay so the calling route can stamp the §5.2.1/§5.3
 * `x-eq-cache: <miss|hit>` header without re-querying the DB. Replay
 * is the "hit" branch; new-insert is "miss".
 */
export interface PostJobResult {
  row: JobRow;
  replayed: boolean;
}

/**
 * §5.3.3 — canonicalize a value for request_hash computation.
 *
 * Recursively sorts the keys of every object (Unicode code-point order,
 * i.e. the default Array.prototype.sort() string comparison) so that
 * JSON.stringify produces a byte-stable representation regardless of source
 * key order at any nesting depth. Arrays preserve element order — array
 * element order is semantically meaningful (e.g. messages[]).
 *
 * The pre-fix implementation passed `Object.keys(request).sort()` as
 * JSON.stringify's REPLACER (an allowlist of top-level keys). A replacer
 * array is applied at EVERY level of the JSON structure, silently dropping
 * any key not present in the top-level key list. Keys like `role`,
 * `content`, `name`, `function`, and every other nested field were erased
 * before hashing, causing two structurally different request bodies to
 * produce the same hash — a catastrophic idempotency collision.
 *
 * The fix: build a recursively key-sorted clone of the value tree BEFORE
 * passing it to JSON.stringify (no replacer), so no key is ever dropped.
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = canonicalize((value as Record<string, unknown>)[k]);
    }
    return sorted;
  }
  return value;
}

/**
 * §5.3.3 — compute request_hash for a validated ChatCompletionRequest.
 *
 * Returns the SHA-256 hex digest of the canonically-ordered JSON encoding of
 * the request body. Canonical ordering: recursive deep key sort at every
 * object level; array element order preserved. See §5.3.3 for the full
 * algorithm and the rationale for recursive (not top-level-only) sorting.
 */
export function hashRequest(request: ChatCompletionRequest): string {
  const canonical = JSON.stringify(canonicalize(request));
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
    /** §5.3.2 — the worker specialist the row binds to at INSERT. Sticky. */
    specialistId: string;
    idempotencyKey: string | null;
    request: ChatCompletionRequest;
    /**
     * Effective deadline in ms — already clamped to JOB_MAX_DEADLINE_MS
     * by the calling route. `postJob` does NOT re-clamp; routes own the
     * `deadline_ms` body-override logic so the clamp shows up in only
     * one place.
     */
    deadlineMs: number;
  } & AuditContext,
): Promise<PostJobResult> {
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
      // Replay: emit job.replayed but don't insert.
      await runInTx(asPool(pool), (tx) =>
        emitAudit(tx, {
          event_type: "job.replayed",
          job_id: row.id,
          actor_specialist_id: args.callerSpecialistId,
          correlation_id: args.correlationId ?? null,
          payload: {
            request_hash: requestHash,
            idempotency_key: args.idempotencyKey,
          },
        }),
      );
      return { row, replayed: true };
    }
  }

  return runInTx(asPool(pool), async (tx) => {
    const inserted = await tx.query(
      `INSERT INTO jobs
         (caller_specialist_id, specialist_id, idempotency_key, request_hash, request_json, deadline_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        args.callerSpecialistId,
        args.specialistId,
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
      correlation_id: args.correlationId ?? null,
      payload: {
        request_hash: requestHash,
        idempotency_key: args.idempotencyKey,
        deadline_at: row.deadline_at,
        model_alias: (args.request as { model?: string }).model ?? null,
        specialist_id: args.specialistId,
      },
    });
    return { row, replayed: false };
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
 * §7.1 atomic fetch. Selects the oldest 'pending' row bound to the
 * authenticated worker specialist and transitions it to 'in_progress'.
 *
 * There is NO FOR UPDATE SKIP LOCKED — each row has exactly one
 * eligible reader (the bound specialist), so there is no contention
 * to resolve. Emits job.started (renamed from job.claimed).
 */
export async function fetchNext(
  pool: Pool,
  args: { specialistId: string; claimWindowMs: number } & AuditContext,
): Promise<JobRow | null> {
  const expires = new Date(Date.now() + args.claimWindowMs);
  return runInTx(asPool(pool), async (tx) => {
    const res = await tx.query(
      `UPDATE jobs SET
         status              = 'in_progress',
         claimed_at          = now(),
         claim_expires_at    = $2,
         claim_heartbeat_at  = now(),
         updated_at          = now()
        WHERE id = (
          SELECT id FROM jobs
           WHERE specialist_id = $1
             AND status        = 'pending'
           ORDER BY created_at ASC
           LIMIT 1
        )
        RETURNING *`,
      [args.specialistId, expires],
    );
    const row = (res.rows as JobRow[])[0] ?? null;
    if (row) {
      await emitAudit(tx, {
        event_type: "job.started",
        job_id: row.id,
        actor_specialist_id: args.specialistId,
        correlation_id: args.correlationId ?? null,
        payload: {
          worker_specialist_id: args.specialistId,
          claim_window_ms: args.claimWindowMs,
          claim_expires_at: row.claim_expires_at,
        },
      });
    }
    return row;
  });
}

/**
 * §5.5 / §7.3 heartbeat. Extends the lease iff the row is bound to
 * the calling specialist and is still pre-terminal. The
 * status IN ('pending','in_progress') predicate is the late-recover
 * path: a sweeper-repost between fetch and heartbeat doesn't lose the
 * worker's lease.
 */
export async function heartbeatClaim(
  pool: Pool,
  args: {
    jobId: string;
    specialistId: string;
    claimWindowMs: number;
  } & AuditContext,
): Promise<JobRow | null> {
  const expires = new Date(Date.now() + args.claimWindowMs);
  return runInTx(asPool(pool), async (tx) => {
    const res = await tx.query(
      `UPDATE jobs SET
         claim_heartbeat_at = now(),
         claim_expires_at = $3,
         updated_at = now()
        WHERE id = $1
          AND specialist_id = $2
          AND status IN ('pending','in_progress')
        RETURNING *`,
      [args.jobId, args.specialistId, expires],
    );
    const row = (res.rows as JobRow[])[0] ?? null;
    if (row) {
      await emitAudit(tx, {
        event_type: "job.heartbeat",
        job_id: row.id,
        actor_specialist_id: args.specialistId,
        correlation_id: args.correlationId ?? null,
        payload: {
          worker_specialist_id: args.specialistId,
          new_claim_expires_at: row.claim_expires_at,
        },
      });
    }
    return row;
  });
}

/**
 * §5.6 deliver. Discriminated by `result` vs. `error`. The row's bound
 * specialist must match; late deliveries after a sweeper repost just
 * work because the binding is sticky.
 */
export async function deliverJob(
  pool: Pool,
  args:
    | ({
        jobId: string;
        specialistId: string;
        result: ChatCompletionResponse;
      } & AuditContext)
    | ({
        jobId: string;
        specialistId: string;
        error: Record<string, unknown>;
      } & AuditContext),
): Promise<JobRow | null> {
  return runInTx(asPool(pool), async (tx) => {
    if ("result" in args) {
      const res = await tx.query(
        `UPDATE jobs SET
           status      = 'delivered',
           result_json = $3,
           updated_at  = now()
          WHERE id = $1
            AND specialist_id = $2
            AND status IN ('pending','in_progress')
          RETURNING *`,
        [args.jobId, args.specialistId, args.result],
      );
      const row = (res.rows as JobRow[])[0] ?? null;
      if (row) {
        await emitAudit(tx, {
          event_type: "job.delivered",
          job_id: row.id,
          actor_specialist_id: args.specialistId,
          correlation_id: args.correlationId ?? null,
          payload: {
            worker_specialist_id: args.specialistId,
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
         error_json = $3,
         updated_at = now()
        WHERE id = $1
          AND specialist_id = $2
          AND status IN ('pending','in_progress')
        RETURNING *`,
      [args.jobId, args.specialistId, args.error],
    );
    const row = (res.rows as JobRow[])[0] ?? null;
    if (row) {
      const err = (args.error as { error?: { type?: unknown; message?: unknown } })
        .error;
      await emitAudit(tx, {
        event_type: "job.failed",
        job_id: row.id,
        actor_specialist_id: args.specialistId,
        correlation_id: args.correlationId ?? null,
        payload: {
          worker_specialist_id: args.specialistId,
          error_type: typeof err?.type === "string" ? err.type : null,
          error_message: typeof err?.message === "string" ? err.message : null,
        },
      });
    }
    return row;
  });
}

/**
 * §5.7 voluntary release. Flips the row back to 'pending' iff the
 * calling specialist is the bound one. specialist_id is NOT cleared —
 * the binding is sticky per §7.5.
 */
export async function releaseClaim(
  pool: Pool,
  args: {
    jobId: string;
    specialistId: string;
    reason: string;
  } & AuditContext,
): Promise<JobRow | null> {
  return runInTx(asPool(pool), async (tx) => {
    const res = await tx.query(
      `UPDATE jobs SET
         status              = 'pending',
         claim_expires_at    = NULL,
         claim_heartbeat_at  = NULL,
         updated_at          = now()
        WHERE id = $1
          AND specialist_id = $2
          AND status IN ('pending','in_progress')
        RETURNING *`,
      [args.jobId, args.specialistId],
    );
    const row = (res.rows as JobRow[])[0] ?? null;
    if (row) {
      await emitAudit(tx, {
        event_type: "job.released",
        job_id: row.id,
        actor_specialist_id: args.specialistId,
        correlation_id: args.correlationId ?? null,
        payload: {
          worker_specialist_id: args.specialistId,
          reason: args.reason,
        },
      });
    }
    return row;
  });
}

/**
 * §5.10 caller-initiated cancel. Pending or in_progress → 'cancelled'.
 * Already-terminal rows are an idempotent no-op (no audit).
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
    if (prior.status !== "pending" && prior.status !== "in_progress") {
      // Terminal — idempotent no-op, no audit.
      return prior;
    }
    const res = await tx.query(
      `UPDATE jobs SET
         status     = 'cancelled',
         updated_at = now()
        WHERE id = $1
          AND status IN ('pending','in_progress')
        RETURNING *`,
      [args.jobId],
    );
    const row = (res.rows as JobRow[])[0] ?? null;
    if (row) {
      await emitAudit(tx, {
        event_type: "job.cancelled",
        job_id: row.id,
        actor_specialist_id: args.requesterSpecialistId,
        correlation_id: args.correlationId ?? null,
        payload: { prior_status: prior.status },
      });
    }
    return row;
  });
}

/**
 * §5.11.2 operator escape hatch. Clears the lease timestamps and
 * returns a stuck non-terminal job to 'pending' so it can be
 * re-claimed. specialist_id is NOT cleared — the binding is sticky
 * per §2.2; if the original specialist recovers it will still see
 * the row on POST /v1/jobs/next.
 *
 * Returns:
 *   - null                 → job not found
 *   - { row, terminal }    → terminal=true when the job was already
 *                            terminal (caller returns 409); terminal=false
 *                            on a successful state transition.
 */
export async function clearSpecialistBinding(
  pool: Pool,
  args: {
    jobId: string;
  } & AuditContext,
): Promise<{ row: JobRow; terminal: boolean } | null> {
  return runInTx(asPool(pool), async (tx) => {
    const existing = await tx.query(
      `SELECT * FROM jobs WHERE id = $1`,
      [args.jobId],
    );
    const prior = (existing.rows as JobRow[])[0] ?? null;
    if (!prior) return null;
    if (prior.status !== "pending" && prior.status !== "in_progress") {
      // Terminal — reject; let the route emit 409.
      return { row: prior, terminal: true };
    }
    const res = await tx.query(
      `UPDATE jobs SET
         status              = 'pending',
         claimed_at          = NULL,
         claim_expires_at    = NULL,
         claim_heartbeat_at  = NULL,
         updated_at          = now()
        WHERE id = $1
          AND status IN ('pending','in_progress')
        RETURNING *`,
      [args.jobId],
    );
    const row = (res.rows as JobRow[])[0] ?? null;
    if (row) {
      await emitAudit(tx, {
        event_type: "job.specialist_cleared",
        job_id: row.id,
        // Master has no specialist binding; NULL is correct here
        // (consistent with sweeper-driven events in §10.1).
        actor_specialist_id: null,
        correlation_id: args.correlationId ?? null,
        payload: {
          prior_status: prior.status,
          specialist_id: row.specialist_id,
        },
      });
    }
    return row ? { row, terminal: false } : null;
  });
}

/**
 * §7.5 sweeper. Two passes:
 *   1. Lease-expiry: reposts 'in_progress' rows whose lease has lapsed
 *      back to 'pending'. specialist_id is NOT cleared — the binding
 *      is sticky.
 *   2. Deadline-expiry: moves over-deadline rows to terminal 'expired'.
 *
 * Both passes emit one audit row per affected job inside the same tx.
 */
export async function sweepStale(
  pool: Pool,
  ctx?: AuditContext,
): Promise<{ reposted: number; expired: number }> {
  return runInTx(asPool(pool), async (tx) => {
    const repostedRes = await tx.query(
      `UPDATE jobs SET
         status              = 'pending',
         claim_expires_at    = NULL,
         claim_heartbeat_at  = NULL,
         updated_at          = now()
        WHERE status           = 'in_progress'
          AND claim_expires_at < now()
          AND deadline_at     >= now()
        RETURNING id, claim_expires_at, specialist_id`,
    );
    type RepostedRow = {
      id: string;
      claim_expires_at: Date | null;
      specialist_id: string;
    };
    for (const row of repostedRes.rows as RepostedRow[]) {
      await emitAudit(tx, {
        event_type: "job.abandoned",
        job_id: row.id,
        actor_specialist_id: row.specialist_id,
        correlation_id: ctx?.correlationId ?? null,
        payload: {
          lease_overran: true,
          worker_specialist_id: row.specialist_id,
        },
      });
    }

    const expiredRes = await tx.query(
      `UPDATE jobs SET
         status     = 'expired',
         error_json = jsonb_build_object(
                        'type', 'timeout',
                        'message', 'job deadline exceeded'
                      ),
         updated_at = now()
        WHERE status     IN ('pending','in_progress')
          AND deadline_at < now()
        RETURNING id, deadline_at`,
    );
    type ExpiredRow = { id: string; deadline_at: Date };
    for (const row of expiredRes.rows as ExpiredRow[]) {
      // SPEC §10.9 — payload is { deadline_at, deadline_overran_by_ms }.
      // Overrun is clamped to 0 because the sweep predicate is
      // `deadline_at < now()` and clock skew could otherwise yield a
      // small negative number.
      const deadlineOverranByMs = Math.max(
        0,
        Math.round(Date.now() - row.deadline_at.getTime()),
      );
      await emitAudit(tx, {
        event_type: "job.expired",
        job_id: row.id,
        actor_specialist_id: null,
        correlation_id: ctx?.correlationId ?? null,
        payload: {
          deadline_at: row.deadline_at,
          deadline_overran_by_ms: deadlineOverranByMs,
        },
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
