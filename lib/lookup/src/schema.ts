import type postgres from "postgres";

export async function ensureSchema(sql: postgres.Sql): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS keys (
      key                      text PRIMARY KEY,
      assessment_count         integer NOT NULL DEFAULT 0,
      total_cost_usd           numeric NOT NULL DEFAULT 0,
      halflife_hours           integer,
      last_assessed_at         timestamptz,
      next_refresh_at          timestamptz,
      refresh_interval_hours   integer,
      created_at               timestamptz NOT NULL DEFAULT now(),
      updated_at               timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS keys_stale
      ON keys (next_refresh_at)
      WHERE next_refresh_at IS NOT NULL
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS keys_prefix
      ON keys (key text_pattern_ops)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS assessments (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      key             text NOT NULL REFERENCES keys(key) ON DELETE CASCADE,
      value           text NOT NULL,
      confidence      numeric NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
      source          text NOT NULL CHECK (source IN ('llm', 'manual', 'import')),
      model           text,
      prompt          text,
      prompt_hash     text,
      reasoning       text,
      input_tokens    integer NOT NULL DEFAULT 0,
      output_tokens   integer NOT NULL DEFAULT 0,
      cost_usd        numeric NOT NULL DEFAULT 0,
      latency_ms      integer,
      is_outlier      boolean NOT NULL DEFAULT false,
      assessed_at     timestamptz NOT NULL DEFAULT now(),
      created_at      timestamptz NOT NULL DEFAULT now()
    )
  `;

  // Idempotent column additions — guards for DBs bootstrapped before these
  // columns existed. The CREATE TABLE above already includes them; these are
  // a no-op on any up-to-date schema. input_tokens + output_tokens record
  // per-assessment token counts so cost_usd can be derived later once a
  // per-model price table exists (cost_usd remains 0 until then — §1.3).
  await sql`
    ALTER TABLE assessments
      ADD COLUMN IF NOT EXISTS input_tokens  integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS output_tokens integer NOT NULL DEFAULT 0
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS assessments_key_time
      ON assessments (key, assessed_at DESC)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS assessments_cost
      ON assessments (cost_usd)
      WHERE cost_usd > 0
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS prompts (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      key             text NOT NULL REFERENCES keys(key) ON DELETE CASCADE,
      prompt          text NOT NULL,
      prompt_hash     text NOT NULL,
      created_at      timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS prompts_key_time
      ON prompts (key, created_at DESC)
  `;

  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS prompts_hash
      ON prompts (key, prompt_hash)
  `;
}
