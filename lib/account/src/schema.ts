import type postgres from "postgres";

/**
 * DDL for the account schema. Run once at service boot (idempotent).
 * The `account` schema and role are created by db/bootstrap.sql;
 * this only creates tables within the schema the role already owns.
 */
export async function ensureSchema(sql: postgres.Sql): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS specialists (
      id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      auth0_user_id         text UNIQUE NOT NULL,
      email                 text NOT NULL,
      role                  text NOT NULL DEFAULT 'user',
      stripe_customer_id    text UNIQUE,
      stripe_subscription_id text UNIQUE,
      wallet_address        text UNIQUE,
      created_at            timestamptz NOT NULL DEFAULT now(),
      updated_at            timestamptz NOT NULL DEFAULT now()
    )
  `;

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

  // Idempotency events (for webhook dedup)
  await sql`
    CREATE TABLE IF NOT EXISTS processed_events (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id      text UNIQUE NOT NULL,
      event_type    text NOT NULL,
      processed_at  timestamptz NOT NULL DEFAULT now()
    )
  `;
}
