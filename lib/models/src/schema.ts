import type postgres from "postgres";

/**
 * DDL for the models schema. Run once at service boot (idempotent).
 * The `models` schema and role are created by db/bootstrap.sql;
 * this only creates tables within the schema the role already owns.
 *
 * Safe to re-run against an existing deployment: every CREATE uses
 * `IF NOT EXISTS`.
 */
export async function ensureSchema(sql: postgres.Sql): Promise<void> {
  // --- Dimension tables (SPEC §2.2) ---

  await sql`
    CREATE TABLE IF NOT EXISTS publishers (
      id            text PRIMARY KEY,
      display_name  text NOT NULL,
      website_url   text,
      is_active     boolean NOT NULL DEFAULT true,
      created_at    timestamptz NOT NULL DEFAULT now(),
      updated_at    timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS access_technologies (
      id              text PRIMARY KEY,
      display_name    text NOT NULL,
      routing_prefix  text NOT NULL,
      is_marketplace  boolean NOT NULL DEFAULT false,
      is_direct_host  boolean NOT NULL DEFAULT false,
      is_active       boolean NOT NULL DEFAULT true,
      created_at      timestamptz NOT NULL DEFAULT now(),
      updated_at      timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS serving_providers (
      id                    text PRIMARY KEY,
      display_name          text NOT NULL,
      website_url           text,
      is_direct_model_host  boolean NOT NULL DEFAULT false,
      is_active             boolean NOT NULL DEFAULT true,
      created_at            timestamptz NOT NULL DEFAULT now(),
      updated_at            timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS capability_profiles (
      id                        text PRIMARY KEY,
      display_name              text NOT NULL,
      offers_tools_contract     boolean NOT NULL,
      offers_reasoning_contract boolean NOT NULL,
      offers_search_contract    boolean NOT NULL
    )
  `;

  // --- Core model tables (SPEC §2.3) ---

  await sql`
    CREATE TABLE IF NOT EXISTS model_families (
      id            text PRIMARY KEY,
      publisher_id  text NOT NULL REFERENCES publishers(id),
      display_name  text NOT NULL,
      is_active     boolean NOT NULL DEFAULT true,
      created_at    timestamptz NOT NULL DEFAULT now(),
      updated_at    timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS snapshots (
      id                          text PRIMARY KEY,
      model_family_id             text NOT NULL REFERENCES model_families(id),
      publisher_id                text NOT NULL REFERENCES publishers(id),
      display_name                text NOT NULL,
      canonical_snapshot_name     text NOT NULL,
      is_current                  boolean NOT NULL DEFAULT true,
      architecture_group_id       text,
      supports_tools              boolean NOT NULL DEFAULT false,
      supports_reasoning          boolean NOT NULL DEFAULT false,
      supports_web_search         boolean NOT NULL DEFAULT false,
      context_window_tokens       integer,
      max_output_tokens           integer,
      input_cost_per_token        numeric,
      output_cost_per_token       numeric,
      reference_blended_price     numeric,
      median_latency_ms           integer,
      median_ttfb_ms              integer,
      reference_intelligence_score numeric,
      reference_tokens_per_second  numeric,
      reference_time_to_first_chunk_in_seconds numeric,
      total_params_b              numeric,
      active_params_b             numeric,
      params_provenance           text,
      tokenizer_family_id         text,
      alignment_method_id         text,
      primary_usecase_id          text NOT NULL DEFAULT 'generalist'
                                  CHECK (primary_usecase_id IN ('generalist', 'code', 'domain', 'image_generation')),
      quality_tier_id             text NOT NULL DEFAULT 'standard'
                                  CHECK (quality_tier_id IN ('frontier', 'efficient', 'standard')),
      primary_modality_id         text NOT NULL DEFAULT 'text'
                                  CHECK (primary_modality_id IN ('text', 'vision_input', 'image_output')),
      license_id                  text NOT NULL DEFAULT 'proprietary'
                                  CHECK (license_id IN ('open_weight', 'proprietary')),
      tags                        text,
      reference_score_status      text NOT NULL DEFAULT 'unmeasured'
                                  CHECK (reference_score_status IN ('measured', 'unmeasured', 'not_applicable')),
      released_at                 date,
      deprecated_at               date,
      scheduled_retirement_at     date,
      onboarded_at                timestamptz,
      tpm                         integer,
      rpm                         integer,
      metadata                    jsonb NOT NULL DEFAULT '{}',
      created_at                  timestamptz NOT NULL DEFAULT now(),
      updated_at                  timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS snapshots_family
    ON snapshots (model_family_id)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS snapshots_publisher
    ON snapshots (publisher_id)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS snapshots_canonical
    ON snapshots (canonical_snapshot_name)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS snapshots_usecase_quality
    ON snapshots (primary_usecase_id, quality_tier_id)
    WHERE is_current = true
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS model_aliases (
      id                    text PRIMARY KEY,
      model_family_id       text NOT NULL REFERENCES model_families(id),
      publisher_id          text NOT NULL REFERENCES publishers(id),
      display_name          text NOT NULL,
      is_moving_alias       boolean NOT NULL DEFAULT false,
      current_snapshot_id   text NOT NULL REFERENCES snapshots(id),
      is_real_alias         boolean NOT NULL DEFAULT false,
      is_active             boolean NOT NULL DEFAULT true,
      created_at            timestamptz NOT NULL DEFAULT now(),
      updated_at            timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS variants (
      id                      text PRIMARY KEY,
      model_id                text NOT NULL,
      access_technology_id    text NOT NULL REFERENCES access_technologies(id),
      serving_provider_id     text NOT NULL REFERENCES serving_providers(id),
      publisher_id            text NOT NULL REFERENCES publishers(id),
      model_family_id         text NOT NULL REFERENCES model_families(id),
      model_alias_id          text REFERENCES model_aliases(id),
      snapshot_id             text NOT NULL REFERENCES snapshots(id),
      capability_profile_id   text NOT NULL REFERENCES capability_profiles(id),
      tools_mode_id           text NOT NULL CHECK (tools_mode_id IN ('native', 'none')),
      reasoning_mode_id       text NOT NULL CHECK (reasoning_mode_id IN ('always', 'optional', 'none')),
      search_mode_id          text NOT NULL CHECK (search_mode_id IN ('always', 'optional', 'auto', 'none')),
      deployment_id           text,
      is_active               boolean NOT NULL DEFAULT true,
      created_at              timestamptz NOT NULL DEFAULT now(),
      updated_at              timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS variants_snapshot
    ON variants (snapshot_id)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS variants_access_tech
    ON variants (access_technology_id)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS variants_model_id
    ON variants (model_id)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS variants_active
    ON variants (is_active)
    WHERE is_active = true
  `;

  // --- Worker pool table (SPEC §2.4) ---

  await sql`
    CREATE TABLE IF NOT EXISTS workers (
      id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      specialist_id     uuid NOT NULL UNIQUE,
      name              text NOT NULL,
      provider          text NOT NULL,
      model_patterns    jsonb NOT NULL,
      capacity          integer NOT NULL DEFAULT 1,
      status            text NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'unhealthy', 'disabled')),
      last_heartbeat_at timestamptz,
      config            jsonb NOT NULL DEFAULT '{}',
      created_at        timestamptz NOT NULL DEFAULT now(),
      updated_at        timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS workers_provider
    ON workers (provider)
    WHERE status = 'active'
  `;
}
