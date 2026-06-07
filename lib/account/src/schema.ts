import type postgres from "postgres";

/**
 * DDL for the account schema. Run once at service boot (idempotent).
 * The `account` schema and role are created by db/bootstrap.sql;
 * this only creates tables within the schema the role already owns.
 *
 * Safe to re-run against an existing deployment: every CREATE uses
 * `IF NOT EXISTS`, every ALTER uses `IF EXISTS` / `IF NOT EXISTS`.
 */
export async function ensureSchema(sql: postgres.Sql): Promise<void> {
  // specialists: original shape from pre-rewrite spec
  await sql`
    CREATE TABLE IF NOT EXISTS specialists (
      id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      auth0_user_id         text UNIQUE,
      email                 text,
      stripe_customer_id    text UNIQUE,
      stripe_subscription_id text UNIQUE,
      wallet_address        text UNIQUE,
      created_at            timestamptz NOT NULL DEFAULT now(),
      updated_at            timestamptz NOT NULL DEFAULT now()
    )
  `;

  // Relax NULL constraints (existing deployments had NOT NULL on these).
  await sql`ALTER TABLE specialists ALTER COLUMN auth0_user_id DROP NOT NULL`;
  await sql`ALTER TABLE specialists ALTER COLUMN email DROP NOT NULL`;
  // Drop the legacy role column — replaced by the owner/agent split + internal gate.
  await sql`ALTER TABLE specialists DROP COLUMN IF EXISTS role`;
  // Owner/agent hierarchy.
  await sql`
    ALTER TABLE specialists
    ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES specialists(id)
  `;
  // Per-actor spend caps (cents).
  await sql`ALTER TABLE specialists ADD COLUMN IF NOT EXISTS daily_cap_cents bigint`;
  await sql`ALTER TABLE specialists ADD COLUMN IF NOT EXISTS monthly_cap_cents bigint`;
  await sql`ALTER TABLE specialists ADD COLUMN IF NOT EXISTS lifetime_cap_cents bigint`;
  // Kill switch. Auth cascades from owner to agents.
  await sql`ALTER TABLE specialists ADD COLUMN IF NOT EXISTS disabled_at timestamptz`;

  await sql`CREATE INDEX IF NOT EXISTS specialists_owner_id_idx ON specialists(owner_id)`;

  // api_keys: original shape + expires_at
  await sql`
    CREATE TABLE IF NOT EXISTS api_keys (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      specialist_id   uuid REFERENCES specialists(id),
      key_hash        text UNIQUE NOT NULL,
      key_prefix      text NOT NULL,
      label           text NOT NULL DEFAULT '',
      last_used_at    timestamptz,
      revoked_at      timestamptz,
      created_at      timestamptz NOT NULL DEFAULT now()
    )
  `;
  await sql`ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS expires_at timestamptz`;

  // credit_grants — local credit ledger (replaces Stripe billing credits)
  await sql`
    CREATE TABLE IF NOT EXISTS credit_grants (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      specialist_id   uuid NOT NULL REFERENCES specialists(id),
      amount_cents    bigint NOT NULL,
      category        text NOT NULL CHECK (category IN ('paid', 'promotional', 'reversal')),
      source          text NOT NULL,
      idempotency_key text UNIQUE NOT NULL,
      metadata        jsonb,
      granted_at      timestamptz NOT NULL DEFAULT now(),
      expires_at      timestamptz
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS credit_grants_specialist_granted_idx
    ON credit_grants(specialist_id, granted_at DESC)
  `;

  // usage_events — local meter (replaces Stripe meter events)
  await sql`
    CREATE TABLE IF NOT EXISTS usage_events (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      specialist_id   uuid NOT NULL REFERENCES specialists(id),
      cost_mills      bigint NOT NULL CHECK (cost_mills >= 0),
      identifier      text UNIQUE NOT NULL,
      recorded_at     timestamptz NOT NULL DEFAULT now(),
      metadata        jsonb
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS usage_events_specialist_recorded_idx
    ON usage_events(specialist_id, recorded_at DESC)
  `;

  // usage_holds — pre-authorization reservations against a balance (SPEC §2.2)
  await sql`
    CREATE TABLE IF NOT EXISTS usage_holds (
      id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      specialist_id     uuid NOT NULL REFERENCES specialists(id),
      cost_mills        bigint NOT NULL CHECK (cost_mills >= 0),
      identifier        text UNIQUE NOT NULL,
      created_at        timestamptz NOT NULL DEFAULT now(),
      expires_at        timestamptz NOT NULL,
      settled_event_id  uuid REFERENCES usage_events(id),
      released_at       timestamptz
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS usage_holds_specialist_expires_idx
    ON usage_holds(specialist_id, expires_at)
  `;

  // audit_events — append-only forensic log
  await sql`
    CREATE TABLE IF NOT EXISTS audit_events (
      id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_type           text NOT NULL,
      actor_specialist_id  uuid REFERENCES specialists(id),
      target_specialist_id uuid REFERENCES specialists(id),
      metadata             jsonb,
      source_ip            text,
      created_at           timestamptz NOT NULL DEFAULT now()
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS audit_events_target_created_idx
    ON audit_events(target_specialist_id, created_at DESC)
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS audit_events_actor_created_idx
    ON audit_events(actor_specialist_id, created_at DESC)
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS audit_events_type_created_idx
    ON audit_events(event_type, created_at DESC)
  `;

  // processed_events — Stripe webhook idempotency
  await sql`
    CREATE TABLE IF NOT EXISTS processed_events (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id      text UNIQUE NOT NULL,
      event_type    text NOT NULL,
      processed_at  timestamptz NOT NULL DEFAULT now()
    )
  `;

  // siwe_nonces — SIWE (Sign-In With Ethereum) single-use challenge nonces (SPEC §15)
  await sql`
    CREATE TABLE IF NOT EXISTS siwe_nonces (
      nonce       text PRIMARY KEY,
      expires_at  timestamptz NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now()
    )
  `;
}
