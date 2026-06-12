import type postgres from "postgres";
import { generateKey, hashKey, extractKeyPrefix, hasKeyPrefix } from "./keys-crypto.js";
import { emitAuditEvent, runInTx, type SqlOrTx } from "./audit.js";

export interface ApiKeyRecord {
  id: string;
  specialistId: string | null;
  keyPrefix: string;
  label: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface CreateKeyResult {
  plaintextKey: string;
  id: string;
  keyPrefix: string;
  label: string;
  expiresAt: Date | null;
  createdAt: Date;
}

/**
 * Create an API key tied to a specialist. Optionally short-lived via
 * `expiresInSeconds` (caller is expected to enforce min ≥ 10 at the route
 * boundary). Emits a `key.issued` audit event in the same transaction.
 */
export async function createApiKey(
  sql: SqlOrTx,
  specialistId: string,
  label = "",
  expiresInSeconds?: number,
  actorSpecialistId?: string | null,
  sourceIp?: string | null,
): Promise<CreateKeyResult> {
  const raw = generateKey();
  const keyHash = hashKey(raw);
  const keyPrefix = extractKeyPrefix(raw);
  const expiresAt = expiresInSeconds && expiresInSeconds > 0
    ? new Date(Date.now() + expiresInSeconds * 1000)
    : null;

  return runInTx(sql, async (tx) => {
    const [record] = await tx`
      INSERT INTO api_keys (specialist_id, key_hash, key_prefix, label, expires_at)
      VALUES (${specialistId}, ${keyHash}, ${keyPrefix}, ${label}, ${expiresAt})
      RETURNING id, key_prefix, label, expires_at, created_at
    `;

    await emitAuditEvent(tx, {
      eventType: "key.issued",
      actorSpecialistId: actorSpecialistId ?? specialistId,
      targetSpecialistId: specialistId,
      metadata: {
        key_id: record.id,
        key_prefix: record.key_prefix,
        label: record.label,
        ...(expiresAt ? { expires_at: expiresAt.toISOString() } : {}),
      },
      sourceIp: sourceIp ?? null,
    });

    return {
      plaintextKey: raw,
      id: record.id as string,
      keyPrefix: record.key_prefix as string,
      label: record.label as string,
      expiresAt: (record.expires_at as Date | null) ?? null,
      createdAt: record.created_at as Date,
    };
  });
}


/**
 * Create a service key (no specialist association). Emits `key.issued` with
 * actor + target both null.
 */
export async function createServiceKey(
  sql: SqlOrTx,
  label = "",
  expiresInSeconds?: number,
  sourceIp?: string | null,
): Promise<CreateKeyResult> {
  const raw = generateKey();
  const keyHash = hashKey(raw);
  const keyPrefix = extractKeyPrefix(raw);
  const expiresAt = expiresInSeconds && expiresInSeconds > 0
    ? new Date(Date.now() + expiresInSeconds * 1000)
    : null;

  return runInTx(sql, async (tx) => {
    const [record] = await tx`
      INSERT INTO api_keys (specialist_id, key_hash, key_prefix, label, expires_at)
      VALUES (${null}, ${keyHash}, ${keyPrefix}, ${label}, ${expiresAt})
      RETURNING id, key_prefix, label, expires_at, created_at
    `;

    await emitAuditEvent(tx, {
      eventType: "key.issued",
      actorSpecialistId: null,
      targetSpecialistId: null,
      metadata: {
        key_id: record.id,
        key_prefix: record.key_prefix,
        label: record.label,
        ...(expiresAt ? { expires_at: expiresAt.toISOString() } : {}),
      },
      sourceIp: sourceIp ?? null,
    });

    return {
      plaintextKey: raw,
      id: record.id as string,
      keyPrefix: record.key_prefix as string,
      label: record.label as string,
      expiresAt: (record.expires_at as Date | null) ?? null,
      createdAt: record.created_at as Date,
    };
  });
}

export interface KeyLookupResult {
  specialistId: string | null;
  email: string | null;
}

/**
 * Detailed validation verdict for a key. Superset of `KeyLookupResult` with
 * the fields a sibling validator derives from its direct SELECT today
 * (surfaces `AuthResult`: specialistId, email, isOwner) plus the key's
 * id/prefix for logging + attribution. SPEC §6.3 (POST /api/keys/lookup).
 */
export interface KeyValidationResult {
  specialistId: string | null;
  email: string | null;
  /** specialist with no owner is itself an owner; service keys are not. */
  isOwner: boolean;
  keyId: string;
  keyPrefix: string;
}

/**
 * Run the §5.2 hot-path lookup against a presented bearer token. Returns the
 * row + its gates' verdict so both `lookupApiKey` and `validateApiKey` share
 * exactly one query and one set of gates. Returns null on any rejection
 * (unrecognized prefix, no row, revoked, expired, disabled specialist/owner)
 * — the single null collapses all rejection reasons by design.
 *
 * On a hit, schedules the best-effort `last_used_at` touch (§5.2 step 7):
 * fire-and-forget, failures swallowed, never blocks the caller.
 */
async function lookupKeyRow(
  sql: SqlOrTx,
  bearerToken: string,
): Promise<Record<string, unknown> | null> {
  if (!hasKeyPrefix(bearerToken)) return null;

  const keyHash = hashKey(bearerToken);

  const rows = await sql`
    SELECT
      k.id            AS key_id,
      k.specialist_id AS specialist_id,
      k.key_prefix    AS key_prefix,
      k.revoked_at    AS revoked_at,
      k.expires_at    AS expires_at,
      s.email         AS email,
      s.disabled_at   AS specialist_disabled_at,
      s.owner_id      AS owner_id,
      o.disabled_at   AS owner_disabled_at
    FROM api_keys k
    LEFT JOIN specialists s ON s.id = k.specialist_id
    LEFT JOIN specialists o ON o.id = s.owner_id
    WHERE k.key_hash = ${keyHash}
    LIMIT 1
  `;

  if (rows.length === 0) return null;
  const row = rows[0];

  // Key gates.
  if (row.revoked_at) return null;
  if (row.expires_at && (row.expires_at as Date).getTime() <= Date.now()) return null;

  // Specialist gates (only when the key belongs to a specialist).
  if (row.specialist_id) {
    if (row.specialist_disabled_at) return null;
    if (row.owner_id && row.owner_disabled_at) return null;
  }

  // Fire-and-forget: update last_used_at.
  sql`UPDATE api_keys SET last_used_at = now() WHERE id = ${row.key_id}`.catch(() => {});

  return row;
}

/**
 * Look up an API key by Bearer token. SPEC §5.2.
 *
 * Returns null on any of: unrecognized prefix, no row, revoked, expired,
 * specialist disabled, or (for agent rows) the owner is disabled. The single
 * null collapses all rejection reasons by design.
 */
export async function lookupApiKey(
  sql: SqlOrTx,
  bearerToken: string,
): Promise<KeyLookupResult | null> {
  const row = await lookupKeyRow(sql, bearerToken);
  if (!row) return null;
  return {
    specialistId: (row.specialist_id as string) ?? null,
    email: (row.email as string) ?? null,
  };
}

/**
 * Validate an API key by Bearer token and return the full verdict. SPEC §6.3
 * (the POST /api/keys/lookup endpoint backing). Same gates and the same
 * fire-and-forget `last_used_at` touch as `lookupApiKey`/§5.2, but returns
 * the richer shape a sibling validator needs (isOwner, keyId, keyPrefix).
 *
 * Returns null on any rejection — the single null collapses all rejection
 * reasons, identical to `lookupApiKey`.
 */
export async function validateApiKey(
  sql: SqlOrTx,
  bearerToken: string,
): Promise<KeyValidationResult | null> {
  const row = await lookupKeyRow(sql, bearerToken);
  if (!row) return null;
  const specialistId = (row.specialist_id as string) ?? null;
  return {
    specialistId,
    email: (row.email as string) ?? null,
    // owner_id null → this specialist has no owner, i.e. it is an owner.
    // Service keys (specialist_id null) are not owners.
    isOwner: specialistId != null && row.owner_id == null,
    keyId: row.key_id as string,
    keyPrefix: row.key_prefix as string,
  };
}

/**
 * Get a key record by its hash.
 */
export async function getKeyByHash(
  sql: SqlOrTx,
  hash: string,
): Promise<ApiKeyRecord | null> {
  const [row] = await sql`
    SELECT id, specialist_id, key_prefix, label, last_used_at, revoked_at, expires_at, created_at
    FROM api_keys WHERE key_hash = ${hash} LIMIT 1
  `;
  return row ? rowToApiKey(row) : null;
}

/**
 * Revoke a key by ID. Optionally scoped to a specialist. Emits `key.revoked`
 * audit event in the same transaction (only when a row was actually revoked).
 */
export async function revokeApiKey(
  sql: SqlOrTx,
  keyId: string,
  specialistId?: string,
  actorSpecialistId?: string | null,
  sourceIp?: string | null,
): Promise<boolean> {
  return runInTx(sql, async (tx) => {
    const rows = specialistId
      ? await tx`
          UPDATE api_keys SET revoked_at = now()
          WHERE id = ${keyId} AND specialist_id = ${specialistId} AND revoked_at IS NULL
          RETURNING id, specialist_id, key_prefix
        `
      : await tx`
          UPDATE api_keys SET revoked_at = now()
          WHERE id = ${keyId} AND revoked_at IS NULL
          RETURNING id, specialist_id, key_prefix
        `;

    if (rows.length === 0) return false;
    const row = rows[0];

    await emitAuditEvent(tx, {
      eventType: "key.revoked",
      actorSpecialistId: actorSpecialistId ?? (row.specialist_id as string | null) ?? null,
      targetSpecialistId: (row.specialist_id as string | null) ?? null,
      metadata: {
        key_id: row.id,
        key_prefix: row.key_prefix,
      },
      sourceIp: sourceIp ?? null,
    });
    return true;
  });
}

/**
 * Revoke a SERVICE key (specialist_id IS NULL) by id. SPEC §6.3.
 *
 * Specialist-owned keys are not revocable through this path — a specialist
 * key id returns false indistinguishably from a missing id. Emits
 * `key.revoked` with actor + target both null, matching service-key
 * issuance.
 */
export async function revokeServiceKey(
  sql: SqlOrTx,
  keyId: string,
  sourceIp?: string | null,
): Promise<boolean> {
  return runInTx(sql, async (tx) => {
    const rows = await tx`
      UPDATE api_keys SET revoked_at = now()
      WHERE id = ${keyId} AND specialist_id IS NULL AND revoked_at IS NULL
      RETURNING id, key_prefix
    `;
    if (rows.length === 0) return false;
    const row = rows[0];

    await emitAuditEvent(tx, {
      eventType: "key.revoked",
      actorSpecialistId: null,
      targetSpecialistId: null,
      metadata: {
        key_id: row.id,
        key_prefix: row.key_prefix,
      },
      sourceIp: sourceIp ?? null,
    });
    return true;
  });
}

/**
 * Revoke all active keys for a specialist. (Audit emission deferred to the
 * caller — typical use is during specialist deletion, which is out of scope
 * for this service.)
 */
export async function revokeAllApiKeys(
  sql: SqlOrTx,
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
  sql: SqlOrTx,
  specialistId: string,
): Promise<ApiKeyRecord[]> {
  const rows = await sql`
    SELECT id, specialist_id, key_prefix, label, last_used_at, revoked_at, expires_at, created_at
    FROM api_keys WHERE specialist_id = ${specialistId}
    ORDER BY created_at DESC
  `;
  return rows.map(rowToApiKey);
}

/**
 * List all service keys (specialist_id IS NULL).
 */
export async function listServiceKeys(
  sql: SqlOrTx,
): Promise<ApiKeyRecord[]> {
  const rows = await sql`
    SELECT id, specialist_id, key_prefix, label, last_used_at, revoked_at, expires_at, created_at
    FROM api_keys WHERE specialist_id IS NULL
    ORDER BY created_at DESC
  `;
  return rows.map(rowToApiKey);
}

/**
 * Touch last_used_at for a key (by hash).
 */
export async function touchLastUsed(
  sql: SqlOrTx,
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
    expiresAt: (row.expires_at as Date) ?? null,
    createdAt: row.created_at as Date,
  };
}
