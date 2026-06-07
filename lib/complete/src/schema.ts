import type { Pool } from "pg";

/**
 * DDL for the complete schema. Run once at boot.
 *
 * Owns the jobs table that backs the OpenAI-compatible sync facade: complete
 * inserts a row, blocks while DB-polling for `status='delivered'` (or
 * `'failed'`/`'expired'`/`'cancelled'`), and returns the result. The work
 * itself is done by worker specialists that claim/heartbeat/deliver against
 * the row via the routes in spec §5.4–§5.7.
 *
 * Idempotent: re-running against an existing store is a no-op for fresh
 * DBs and migrates pre-spec column values + constraints in place.
 */
export async function ensureSchema(pool: Pool): Promise<void> {
  // Fresh DBs land on the spec-shaped table directly. The status default
  // and CHECK constraint match the new vocabulary (§6); `claim_epoch` is
  // present from row 1.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS jobs (
      id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      caller_specialist_id     uuid NOT NULL,
      idempotency_key          text,
      request_hash             text NOT NULL,
      request_json             jsonb NOT NULL,
      status                   text NOT NULL DEFAULT 'pending'
                                 CHECK (status IN ('pending','claimed','delivered','failed','expired','cancelled')),
      claim_specialist_id      uuid,
      claim_epoch              bigint NOT NULL DEFAULT 0,
      claimed_at               timestamptz,
      claim_expires_at         timestamptz,
      claim_heartbeat_at       timestamptz,
      result_json              jsonb,
      error_json               jsonb,
      deadline_at              timestamptz NOT NULL,
      created_at               timestamptz NOT NULL DEFAULT now(),
      updated_at               timestamptz NOT NULL DEFAULT now()
    )
  `);

  // Pre-spec databases: migrate the old vocabulary in place. The order
  // matters — rename the data first so the new CHECK constraint accepts
  // it, then swap the constraint, then update the column default. None
  // of these statements is destructive against a fresh DB (the UPDATEs
  // no-op; the constraint swap is idempotent under DROP IF EXISTS).
  await pool.query(
    `UPDATE jobs SET status = 'pending' WHERE status = 'posted'`,
  );
  await pool.query(
    `UPDATE jobs SET status = 'cancelled' WHERE status = 'cancelled_by_requestor'`,
  );

  // Add claim_epoch on existing tables that predate the fencing-token spec.
  await pool.query(
    `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS claim_epoch bigint NOT NULL DEFAULT 0`,
  );

  // Swap the CHECK constraint to the spec vocabulary.
  await pool.query(`ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_status_check`);
  await pool.query(
    `ALTER TABLE jobs ADD CONSTRAINT jobs_status_check
       CHECK (status IN ('pending','claimed','delivered','failed','expired','cancelled'))`,
  );

  // Rebase the column default to the new vocabulary.
  await pool.query(`ALTER TABLE jobs ALTER COLUMN status SET DEFAULT 'pending'`);

  // Indexes (§2.2). Drop the pre-spec partial indexes and recreate against
  // the new status values. CREATE INDEX IF NOT EXISTS keeps the second
  // boot a no-op.
  await pool.query(`DROP INDEX IF EXISTS jobs_posted`);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS jobs_idem
      ON jobs (caller_specialist_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS jobs_pending
      ON jobs (created_at)
      WHERE status = 'pending'
  `);

  // jobs_sweep's predicate references the new status names; drop the old
  // index and recreate to ensure the WHERE clause matches the live data.
  await pool.query(`DROP INDEX IF EXISTS jobs_sweep`);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS jobs_sweep
      ON jobs (deadline_at)
      WHERE status IN ('pending','claimed')
  `);

  // §2.2 / §10 audit ledger. Append-only. The service never reads from
  // this table on a hot path; it exists for operator inspection and
  // compliance reconstructions. Retention is an operator concern.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS audit_events (
      id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_type               text NOT NULL,
      job_id                   uuid REFERENCES jobs(id),
      actor_specialist_id      uuid,
      claim_epoch              bigint,
      correlation_id           text,
      payload                  jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at               timestamptz NOT NULL DEFAULT now()
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS audit_events_job
      ON audit_events (job_id, created_at)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS audit_events_type_time
      ON audit_events (event_type, created_at)
  `);
}
