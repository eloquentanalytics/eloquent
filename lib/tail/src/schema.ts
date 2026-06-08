import type postgres from "postgres";

/**
 * DDL for the tail schema. Run once at service boot (idempotent).
 * The `tail` schema and role are created by db/bootstrap.sql;
 * this only creates tables within the schema the role already owns.
 *
 * Safe to re-run against an existing deployment: every CREATE uses
 * `IF NOT EXISTS`.
 */
export async function ensureSchema(sql: postgres.Sql): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS whitelist (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      label       text NOT NULL,
      auth_type   text NOT NULL CHECK (auth_type IN ('token', 'ip')),
      token_hash  text UNIQUE,
      ip_address  text UNIQUE,
      scopes      jsonb NOT NULL DEFAULT '{"services":"*","level":"debug"}',
      is_active   boolean NOT NULL DEFAULT true,
      is_auto     boolean NOT NULL DEFAULT false,
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now(),
      expires_at  timestamptz,
      CONSTRAINT whitelist_auth_check CHECK (
        (auth_type = 'token' AND token_hash IS NOT NULL AND ip_address IS NULL) OR
        (auth_type = 'ip' AND ip_address IS NOT NULL AND token_hash IS NULL)
      )
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS connections (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      whitelist_id    uuid REFERENCES whitelist(id),
      transport       text NOT NULL CHECK (transport IN ('websocket', 'sse', 'chunked')),
      filters         jsonb NOT NULL,
      remote_addr     text,
      user_agent      text,
      connected_at    timestamptz NOT NULL DEFAULT now(),
      disconnected_at timestamptz,
      lines_sent      bigint NOT NULL DEFAULT 0
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS whitelist_auth_type
    ON whitelist (auth_type)
    WHERE is_active = true
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS whitelist_ip
    ON whitelist (ip_address)
    WHERE auth_type = 'ip' AND is_active = true
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS whitelist_token
    ON whitelist (token_hash)
    WHERE auth_type = 'token' AND is_active = true
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS connections_active
    ON connections (connected_at)
    WHERE disconnected_at IS NULL
  `;
}
