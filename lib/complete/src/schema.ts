import type { Pool } from "pg";

/**
 * DDL for the complete schema. Run once at boot. Owns the jobs table that
 * backs the OpenAI-compatible sync API: complete writes a row, blocks while
 * polling for `status='delivered'`, and returns `result_json` to the caller.
 *
 * Complete is unaware of who delivers the work. Claimer agents authenticate
 * separately, call `/v1/internal/claim` to lease a posted job, and
 * `/v1/internal/deliver` to post the result.
 */
export async function ensureSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS jobs (
      id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      caller_specialist_id     uuid NOT NULL,
      idempotency_key          text,
      request_hash             text NOT NULL,
      request_json             jsonb NOT NULL,
      status                   text NOT NULL DEFAULT 'posted'
                                 CHECK (status IN ('posted','claimed','delivered','expired','cancelled_by_requestor')),
      claim_specialist_id      uuid,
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

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS jobs_idem
      ON jobs (caller_specialist_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS jobs_posted
      ON jobs (created_at)
      WHERE status = 'posted'
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS jobs_sweep
      ON jobs (deadline_at)
      WHERE status IN ('posted','claimed')
  `);
}
