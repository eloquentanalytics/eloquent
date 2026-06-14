import type postgres from "postgres";

/**
 * Idempotent schema bootstrap for the `list` service. Runs as the `list`
 * role, whose default search_path is `list, public`, so unqualified table
 * names land in the `list` schema.
 */
export async function ensureSchema(sql: postgres.Sql): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS lists (
      slug                     text PRIMARY KEY,
      title                    text NOT NULL,
      active_definition_id     uuid,
      active_discovery_id      uuid,
      active_dedup_id          uuid,
      active_removal_id        uuid,
      confirmed_count          integer NOT NULL DEFAULT 0,
      pending_count            integer NOT NULL DEFAULT 0,
      rejected_count           integer NOT NULL DEFAULT 0,
      total_cost_usd           numeric NOT NULL DEFAULT 0,
      last_refreshed_at        timestamptz,
      next_refresh_at          timestamptz,
      refresh_interval_hours   integer,
      removal_interval_hours   integer,
      created_at               timestamptz NOT NULL DEFAULT now(),
      updated_at               timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS lists_stale
      ON lists (next_refresh_at)
      WHERE next_refresh_at IS NOT NULL
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS prompt_revisions (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug            text NOT NULL REFERENCES lists(slug) ON DELETE CASCADE,
      kind            text NOT NULL CHECK (kind IN ('definition', 'discovery', 'dedup', 'removal')),
      prompt          text NOT NULL,
      prompt_hash     text NOT NULL,
      created_at      timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS prompt_revisions_slug_kind_time
      ON prompt_revisions (slug, kind, created_at DESC)
  `;

  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS prompt_revisions_hash
      ON prompt_revisions (slug, kind, prompt_hash)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS runs (
      id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug                text NOT NULL REFERENCES lists(slug) ON DELETE CASCADE,
      trigger             text NOT NULL CHECK (trigger IN ('manual', 'scheduled')),
      started_at          timestamptz NOT NULL DEFAULT now(),
      completed_at        timestamptz,
      discovered          integer NOT NULL DEFAULT 0,
      deduped             integer NOT NULL DEFAULT 0,
      judged_accepted     integer NOT NULL DEFAULT 0,
      judged_pending      integer NOT NULL DEFAULT 0,
      judged_rejected     integer NOT NULL DEFAULT 0,
      removed             integer NOT NULL DEFAULT 0,
      cost_usd            numeric NOT NULL DEFAULT 0,
      error               text
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS runs_slug_time
      ON runs (slug, started_at DESC)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS items (
      id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug                    text NOT NULL REFERENCES lists(slug) ON DELETE CASCADE,
      canonical_id            uuid NOT NULL,
      label                   text NOT NULL,
      body                    text,
      source_url              text,
      status                  text NOT NULL CHECK (status IN ('confirmed', 'pending', 'rejected', 'removed', 'duplicate')),
      discovered_by_model     text,
      discovery_run_id        uuid REFERENCES runs(id),
      duplicate_of            uuid,
      created_at              timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS items_slug_status
      ON items (slug, status, created_at DESC)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS items_canonical
      ON items (canonical_id, created_at DESC)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS items_run
      ON items (discovery_run_id)
  `;

  // §4.4: last_checked_at — denormalized column stamped by the removal
  // sweep on every item it examines (removed OR retained). Enables
  // rotation ordering (ASC NULLS FIRST) so no item is starved.
  await sql`
    ALTER TABLE items
      ADD COLUMN IF NOT EXISTS last_checked_at timestamptz
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS items_sweep
      ON items (slug, last_checked_at ASC NULLS FIRST)
      WHERE status = 'confirmed'
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS candidates (
      id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug                    text NOT NULL REFERENCES lists(slug) ON DELETE CASCADE,
      run_id                  uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      label                   text NOT NULL,
      body                    text,
      source_url              text,
      discovered_by_model     text NOT NULL,
      normalized_key          text NOT NULL,
      dedup_decision          text CHECK (dedup_decision IN ('unique', 'duplicate', 'ambiguous')),
      dedup_matched_item_id   uuid,
      dedup_reasoning         text,
      judge_decision          text CHECK (judge_decision IN ('accept', 'reject', 'escalate')),
      judge_yes_count         integer NOT NULL DEFAULT 0,
      judge_no_count          integer NOT NULL DEFAULT 0,
      judge_avg_confidence    numeric,
      promoted_item_id        uuid REFERENCES items(id),
      created_at              timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS candidates_slug_run
      ON candidates (slug, run_id)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS candidates_norm
      ON candidates (slug, normalized_key)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS votes (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      candidate_id    uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
      model           text NOT NULL,
      verdict         text NOT NULL CHECK (verdict IN ('yes', 'no', 'abstain')),
      confidence      numeric NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
      reasoning       text,
      input_tokens    integer NOT NULL DEFAULT 0,
      output_tokens   integer NOT NULL DEFAULT 0,
      cost_usd        numeric NOT NULL DEFAULT 0,
      latency_ms      integer,
      created_at      timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS votes_candidate
      ON votes (candidate_id)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS feedback_events (
      id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug                    text NOT NULL REFERENCES lists(slug) ON DELETE CASCADE,
      item_id                 uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      verdict                 text NOT NULL CHECK (verdict IN ('positive', 'negative')),
      reason                  text,
      previously_confirmed    boolean NOT NULL DEFAULT false,
      created_at              timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS feedback_events_slug_time
      ON feedback_events (slug, created_at DESC)
  `;
}
