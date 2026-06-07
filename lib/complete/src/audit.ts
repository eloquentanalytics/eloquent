import type { Pool, PoolClient } from "pg";

/**
 * §10.1 of lib/complete/spec/SPEC.md — audit_events vocabulary.
 *
 * Every state transition emits exactly one row of these types. The set
 * is closed: a new event_type requires a spec amendment first.
 *
 * `model.dispatched` is a worker-emitted event (the worker tells the
 * service which provider it dispatched to before the provider call
 * completes); the route that emits it lands in task 37.
 */
export type AuditEventType =
  | "job.submitted"
  | "job.replayed"
  | "job.claimed"
  | "job.heartbeat"
  | "job.delivered"
  | "job.failed"
  | "job.released"
  | "job.abandoned"
  | "job.expired"
  | "job.cancelled"
  | "model.dispatched";

export interface AuditEvent {
  event_type: AuditEventType;
  job_id: string | null;
  actor_specialist_id: string | null;
  claim_epoch: number | null;
  correlation_id: string | null;
  payload: Record<string, unknown>;
}

/**
 * Anything with a pg-compatible `.query()` method. Both `pg.Pool` and
 * `pg.PoolClient` satisfy it; so does the CapturingPool used by unit
 * tests. The state-change helpers in src/jobs.ts pass a PoolClient
 * obtained from runInTx so the emit lives in the same transaction as
 * the UPDATE.
 */
export interface Queryable {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: unknown[]; rowCount?: number | null }>;
}

/**
 * §10.2 same-transaction invariant. The audit insert runs against the
 * same client (transaction handle) as the state change, so a rollback
 * loses both or neither.
 *
 * Column order on the INSERT mirrors the order in the audit_events DDL
 * (event_type, job_id, actor_specialist_id, claim_epoch, correlation_id,
 * payload). The test mock keys off this order to extract event_type
 * from values[0] and payload from values[5].
 */
export async function emitAudit(q: Queryable, event: AuditEvent): Promise<void> {
  await q.query(
    `INSERT INTO audit_events
       (event_type, job_id, actor_specialist_id, claim_epoch, correlation_id, payload)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      event.event_type,
      event.job_id,
      event.actor_specialist_id,
      event.claim_epoch,
      event.correlation_id,
      event.payload,
    ],
  );
}

/**
 * Minimal pg.Pool-with-connect shape that runInTx needs. Real
 * `pg.Pool.connect()` returns a `PoolClient`; the unit-test mock
 * returns an object with the same `query` + `release` surface.
 */
export interface ConnectablePool {
  connect(): Promise<{
    query: Queryable["query"];
    release(): void;
  }>;
}

/**
 * Run `fn` inside a single Postgres transaction. The client is released
 * back to the pool in `finally` regardless of whether the block
 * committed or rolled back, so connection leaks are not possible.
 *
 * Rollback is best-effort: if BEGIN itself failed, the ROLLBACK is a
 * no-op (PG won't have started a tx). If the block throws AFTER COMMIT
 * (e.g. an audit emit racing the COMMIT) the ROLLBACK is rejected by
 * Postgres ("no transaction in progress") and silently swallowed so
 * the original error reaches the caller.
 */
export async function runInTx<T>(
  pool: ConnectablePool,
  fn: (tx: Queryable) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    try {
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // swallow; the original error is what the caller cares about.
      }
      throw err;
    }
  } finally {
    client.release();
  }
}

/**
 * Cast bridge between pg's typed Pool and our minimal interface.
 * Centralizes the `unknown as ConnectablePool` so callers don't sprinkle
 * casts at every runInTx site.
 */
export function asPool(pool: Pool | ConnectablePool): ConnectablePool {
  return pool as ConnectablePool;
}

// Re-export PoolClient for callers that want the real-pg type.
export type { PoolClient };
