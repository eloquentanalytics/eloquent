import type postgres from "postgres";

/**
 * DDL for the agents schema. Run once at service boot (idempotent).
 * The `agents` schema and role are created by db/bootstrap.sql;
 * this only creates tables within the schema the role already owns.
 *
 * Safe to re-run against an existing deployment: every CREATE uses
 * `IF NOT EXISTS`.
 */
export async function ensureSchema(sql: postgres.Sql): Promise<void> {
  // agent_definitions: one row per agent (SPEC §2.2)
  await sql`
    CREATE TABLE IF NOT EXISTS agent_definitions (
      id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      specialist_id     uuid NOT NULL UNIQUE,
      name              text NOT NULL,
      description       text,
      script            text NOT NULL,
      cron_expression   text NOT NULL,
      timezone          text NOT NULL DEFAULT 'UTC',
      timeout_ms        bigint NOT NULL DEFAULT 30000,
      hold_cost_mills   bigint NOT NULL DEFAULT 100,
      env               jsonb NOT NULL DEFAULT '{}',
      enabled_at        timestamptz,
      last_run_at       timestamptz,
      next_run_at       timestamptz,
      deleted_at        timestamptz,
      created_at        timestamptz NOT NULL DEFAULT now(),
      updated_at        timestamptz NOT NULL DEFAULT now()
    )
  `;

  // Scheduler hot-path index
  await sql`
    CREATE INDEX IF NOT EXISTS definitions_next_run
    ON agent_definitions (next_run_at)
    WHERE enabled_at IS NOT NULL AND deleted_at IS NULL
  `;

  // agent_runs: one row per execution attempt (SPEC §2.2)
  await sql`
    CREATE TABLE IF NOT EXISTS agent_runs (
      id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      definition_id     uuid NOT NULL REFERENCES agent_definitions(id),
      trigger           text NOT NULL CHECK (trigger IN ('cron', 'manual')),
      status            text NOT NULL DEFAULT 'running'
                        CHECK (status IN ('running', 'completed', 'failed', 'skipped')),
      hold_id           uuid,
      console_log       jsonb NOT NULL DEFAULT '[]',
      result_json       jsonb,
      error_message     text,
      error_stack       text,
      started_at        timestamptz NOT NULL DEFAULT now(),
      finished_at       timestamptz,
      duration_ms       bigint
    )
  `;

  // Definition + time index for run history queries
  await sql`
    CREATE INDEX IF NOT EXISTS runs_definition_time
    ON agent_runs (definition_id, started_at DESC)
  `;

  // Crash recovery index
  await sql`
    CREATE INDEX IF NOT EXISTS runs_status
    ON agent_runs (status)
    WHERE status = 'running'
  `;

  // At-most-once unique guard (SPEC §2.2.2 / §6.3): at most one 'running'
  // row per definition at any instant. A concurrent INSERT of a second
  // 'running' row raises a unique-violation, which the scheduler and the
  // manual trigger treat as "a run is already in flight".
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS runs_one_running_per_definition
    ON agent_runs (definition_id)
    WHERE status = 'running'
  `;
}
