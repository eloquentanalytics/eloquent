import type postgres from "postgres";
import { generateKey, hashKey, extractKeyPrefix, hasKeyPrefix } from "./keys-crypto.js";

export interface ApiKeyRecord {
  id: string;
  specialistId: string | null;
  keyPrefix: string;
  label: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

/**
 * Create an API key tied to a specialist.
 */
export async function createApiKey(
  sql: postgres.Sql,
  specialistId: string,
  label = "",
): Promise<{ plaintextKey: string; id: string; keyPrefix: string; label: string; createdAt: Date }> {
  const raw = generateKey();
  const keyHash = hashKey(raw);
  const keyPrefix = extractKeyPrefix(raw);

  const [record] = await sql`
    INSERT INTO api_keys (specialist_id, key_hash, key_prefix, label)
    VALUES (${specialistId}, ${keyHash}, ${keyPrefix}, ${label})
    RETURNING id, key_prefix, label, created_at
  `;

  return {
    plaintextKey: raw,
    id: record.id as string,
    keyPrefix: record.key_prefix as string,
    label: record.label as string,
    createdAt: record.created_at as Date,
  };
}

/**
 * Create a service key (no specialist association).
 */
export async function createServiceKey(
  sql: postgres.Sql,
  label = "",
): Promise<{ plaintextKey: string; id: string; keyPrefix: string; label: string; createdAt: Date }> {
  const raw = generateKey();
  const keyHash = hashKey(raw);
  const keyPrefix = extractKeyPrefix(raw);

  const [record] = await sql`
    INSERT INTO api_keys (specialist_id, key_hash, key_prefix, label)
    VALUES (${null}, ${keyHash}, ${keyPrefix}, ${label})
    RETURNING id, key_prefix, label, created_at
  `;

  return {
    plaintextKey: raw,
    id: record.id as string,
    keyPrefix: record.key_prefix as string,
    label: record.label as string,
    createdAt: record.created_at as Date,
  };
}

/**
 * Look up a specialist by Bearer token. Returns null if key is invalid or revoked.
 * Supports both "eqk-" and legacy "ep_k_" prefixes.
 */
export async function lookupApiKey(
  sql: postgres.Sql,
  bearerToken: string,
): Promise<{ specialistId: string | null; email: string | null; role: string | null } | null> {
  if (!hasKeyPrefix(bearerToken)) return null;

  const keyHash = hashKey(bearerToken);

  const rows = await sql`
    SELECT
      k.id AS key_id,
      k.specialist_id,
      k.revoked_at,
      s.email,
      s.role
    FROM api_keys k
    LEFT JOIN specialists s ON s.id = k.specialist_id
    WHERE k.key_hash = ${keyHash}
    LIMIT 1
  `;

  if (rows.length === 0 || rows[0].revoked_at) return null;

  const row = rows[0];

  // Fire-and-forget: update last_used_at
  sql`UPDATE api_keys SET last_used_at = now() WHERE id = ${row.key_id}`.catch(() => {});

  return {
    specialistId: (row.specialist_id as string) ?? null,
    email: (row.email as string) ?? null,
    role: (row.role as string) ?? null,
  };
}

/**
 * Get a key record by its hash.
 */
export async function getKeyByHash(
  sql: postgres.Sql,
  hash: string,
): Promise<ApiKeyRecord | null> {
  const [row] = await sql`
    SELECT id, specialist_id, key_prefix, label, last_used_at, revoked_at, created_at
    FROM api_keys WHERE key_hash = ${hash} LIMIT 1
  `;
  return row ? rowToApiKey(row) : null;
}

/**
 * Revoke a key by ID. Optionally scoped to a specialist.
 */
export async function revokeApiKey(
  sql: postgres.Sql,
  keyId: string,
  specialistId?: string,
): Promise<boolean> {
  let result;
  if (specialistId) {
    result = await sql`
      UPDATE api_keys SET revoked_at = now()
      WHERE id = ${keyId} AND specialist_id = ${specialistId} AND revoked_at IS NULL
    `;
  } else {
    result = await sql`
      UPDATE api_keys SET revoked_at = now()
      WHERE id = ${keyId} AND revoked_at IS NULL
    `;
  }
  return result.count > 0;
}

/**
 * Revoke all active keys for a specialist.
 */
export async function revokeAllApiKeys(
  sql: postgres.Sql,
  specialistId: string,
): Promise<number> {
  const result = await sql`
    UPDATE api_keys SET revoked_at = now()
    WHERE specialist_id = ${specialistId} AND revoked_at IS NULL
  `;
  return result.count;
}

/**
 * List all keys for a specialist (including revoked).
 */
export async function listApiKeys(
  sql: postgres.Sql,
  specialistId: string,
): Promise<ApiKeyRecord[]> {
  const rows = await sql`
    SELECT id, specialist_id, key_prefix, label, last_used_at, revoked_at, created_at
    FROM api_keys WHERE specialist_id = ${specialistId}
    ORDER BY created_at DESC
  `;
  return rows.map(rowToApiKey);
}

/**
 * List all service keys (specialist_id IS NULL).
 */
export async function listServiceKeys(
  sql: postgres.Sql,
): Promise<ApiKeyRecord[]> {
  const rows = await sql`
    SELECT id, specialist_id, key_prefix, label, last_used_at, revoked_at, created_at
    FROM api_keys WHERE specialist_id IS NULL
    ORDER BY created_at DESC
  `;
  return rows.map(rowToApiKey);
}

/**
 * Touch last_used_at for a key (by hash).
 */
export async function touchLastUsed(
  sql: postgres.Sql,
  hash: string,
): Promise<void> {
  await sql`UPDATE api_keys SET last_used_at = now() WHERE key_hash = ${hash}`;
}

function rowToApiKey(row: Record<string, unknown>): ApiKeyRecord {
  return {
    id: row.id as string,
    specialistId: (row.specialist_id as string) ?? null,
    keyPrefix: row.key_prefix as string,
    label: row.label as string,
    lastUsedAt: (row.last_used_at as Date) ?? null,
    revokedAt: (row.revoked_at as Date) ?? null,
    createdAt: row.created_at as Date,
  };
}
