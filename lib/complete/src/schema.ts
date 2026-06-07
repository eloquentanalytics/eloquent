import type { Pool } from "pg";

/**
 * DDL for the complete schema. Run once at boot.
 *
 * Owns the jobs table that backs the OpenAI-compatible sync facade: complete
 * inserts a row, blocks while DB-polling for `status='delivered'` (or
 * `'failed'`/`'expired'`/`'cancelled'`), and returns the result. The work
 * itself is done by the worker specialist bound to the row at INSERT, via
 * the routes in spec §5.4–§5.7.
 *
 * Idempotent: re-running against an existing store is a no-op for fresh
 * DBs and migrates pre-spec column values + constraints in place. The
 * task-42 migration:
 *
 *   - adds `specialist_id` (NOT NULL, sticky per §2.2),
 *   - renames status 'claimed' → 'in_progress',
 *   - drops `claim_specialist_id` and `claim_epoch`,
 *   - rebuilds the partial indexes against the new vocabulary.
 *
 * Each step uses `IF EXISTS` / `IF NOT EXISTS` guards so re-boots are no-ops.
 */
export async function ensureSchema(pool: Pool): Promise<void> {
  // Fresh DBs land on the spec-shaped table directly. The status default
  // and CHECK constraint match the new vocabulary (§6); `specialist_id`
  // is present from row 1 and sticky for life (no NULL allowed once set).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS jobs (
      id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      caller_specialist_id     uuid NOT NULL,
      specialist_id            uuid,
      idempotency_key          text,
      request_hash             text NOT NULL,
      request_json             jsonb NOT NULL,
      status                   text NOT NULL DEFAULT 'pending'
                                 CHECK (status IN ('pending','in_progress','delivered','failed','expired','cancelled')),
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

  // ---------- Pre-spec migrations (idempotent, in order) ----------

  // Pre-task-42 databases used 'posted' and 'cancelled_by_requestor';
  // migrate those before the next CHECK swap.
  await pool.query(
    `UPDATE jobs SET status = 'pending' WHERE status = 'posted'`,
  );
  await pool.query(
    `UPDATE jobs SET status = 'cancelled' WHERE status = 'cancelled_by_requestor'`,
  );
  // Pre-task-42 'claimed' → 'in_progress'.
  await pool.query(
    `UPDATE jobs SET status = 'in_progress' WHERE status = 'claimed'`,
  );

  // Add specialist_id on existing tables that predate task-42. The
  // column is nullable in DDL initially; the backfill below populates
  // it from the old claim_specialist_id (filled for delivered rows) or
  // caller_specialist_id (a reasonable fallback for pre-delivery
  // terminal rows whose worker is unknown).
  await pool.query(
    `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS specialist_id uuid`,
  );
  // The backfill references `claim_specialist_id`, which is dropped
  // below. After the first successful run that column no longer exists,
  // and on re-boot (or on any fresh install) referencing it raises
  // `column "claim_specialist_id" does not exist`. Guard with an
  // information_schema check so the UPDATE only runs while the legacy
  // column is still around.
  await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_name = 'jobs' AND column_name = 'claim_specialist_id'
      ) THEN
        EXECUTE 'UPDATE jobs SET specialist_id = COALESCE(specialist_id, claim_specialist_id, caller_specialist_id) WHERE specialist_id IS NULL';
      END IF;
    END
    $$
  `);
  // Belt-and-suspenders for the post-migration / fresh-install path
  // where the legacy column never existed and the row was inserted with
  // specialist_id = NULL somehow (shouldn't happen — the route
  // requires specialist_id in the body — but a partial-migration row
  // could leave a NULL behind). caller_specialist_id is NOT NULL so
  // this is always safe.
  await pool.query(
    `UPDATE jobs SET specialist_id = caller_specialist_id WHERE specialist_id IS NULL`,
  );
  // After backfill, enforce NOT NULL. Safe because the backfill above
  // either populated the column from claim_specialist_id or fell
  // through to caller_specialist_id (NOT NULL).
  await pool.query(`ALTER TABLE jobs ALTER COLUMN specialist_id SET NOT NULL`);

  // Drop the obsolete fencing columns. These ALTERs are no-ops on
  // fresh DBs.
  await pool.query(`ALTER TABLE jobs DROP COLUMN IF EXISTS claim_specialist_id`);
  await pool.query(`ALTER TABLE jobs DROP COLUMN IF EXISTS claim_epoch`);

  // Swap the CHECK constraint to the new vocabulary. DROP IF EXISTS so
  // re-boot is idempotent; the constraint name is unchanged.
  await pool.query(`ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_status_check`);
  await pool.query(
    `ALTER TABLE jobs ADD CONSTRAINT jobs_status_check
       CHECK (status IN ('pending','in_progress','delivered','failed','expired','cancelled'))`,
  );

  // Rebase the column default.
  await pool.query(`ALTER TABLE jobs ALTER COLUMN status SET DEFAULT 'pending'`);

  // ---------- Indexes (§2.2 — rebuilt against the new vocab) ----------

  // Drop pre-spec / pre-task-42 partial indexes whose predicates name
  // the old vocabulary, then recreate. CREATE INDEX IF NOT EXISTS
  // keeps the second boot a no-op.
  await pool.query(`DROP INDEX IF EXISTS jobs_posted`);
  await pool.query(`DROP INDEX IF EXISTS jobs_pending`);
  await pool.query(`DROP INDEX IF EXISTS jobs_sweep`);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS jobs_idem
      ON jobs (caller_specialist_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL
  `);

  // jobs_pending leads with specialist_id so each worker's POST
  // /v1/jobs/next scans its own slice cheaply, with FIFO ordering
  // preserved within that slice.
  await pool.query(`
    CREATE INDEX IF NOT EXISTS jobs_pending
      ON jobs (specialist_id, created_at)
      WHERE status = 'pending'
  `);

  // jobs_sweep covers both pre-terminal statuses for the deadline-
  // expiry sweep.
  await pool.query(`
    CREATE INDEX IF NOT EXISTS jobs_sweep
      ON jobs (deadline_at)
      WHERE status IN ('pending','in_progress')
  `);

  // §2.2 / §10 audit ledger. Append-only. Fresh DBs land on the
  // spec-shaped table directly; the ALTER below drops the legacy
  // claim_epoch column from pre-task-42 databases (no-op on fresh
  // DBs since CREATE TABLE IF NOT EXISTS just ran without it).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS audit_events (
      id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_type               text NOT NULL,
      job_id                   uuid REFERENCES jobs(id),
      actor_specialist_id      uuid,
      correlation_id           text,
      payload                  jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at               timestamptz NOT NULL DEFAULT now()
    )
  `);
  await pool.query(
    `ALTER TABLE audit_events DROP COLUMN IF EXISTS claim_epoch`,
  );

  await pool.query(`
    CREATE INDEX IF NOT EXISTS audit_events_job
      ON audit_events (job_id, created_at)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS audit_events_type_time
      ON audit_events (event_type, created_at)
  `);
}
