import { createHash, randomBytes } from "node:crypto";
import type { KeyMetadata, KeyStore } from "./store.js";

const KEY_PREFIX = "eqk-";
const ACCOUNT_SCHEMA = "account";

/**
 * Minimal Postgres surface (satisfied by `pg.Pool`) for DI / testing.
 */
export interface PgLike {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}

function generateKey(): string {
  return KEY_PREFIX + randomBytes(32).toString("base64url");
}

function hashKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * KeyStore adapter that reads from the account schema's api_keys table.
 * Complete's CachingKeyStore wraps this adapter.
 *
 * Read operations (getByHash, listKeys) query account.api_keys directly
 * via cross-schema SELECT (granted in db/bootstrap.sql).
 *
 * Auth-path gates applied in `getByHash` (kept in sync with
 * lib/account/src/lib/api-keys.ts `lookupApiKey`):
 *   - key.revoked_at must be null
 *   - key.expires_at must be null or in the future
 *   - specialist.disabled_at must be null (when the key has a specialist)
 *   - if the specialist has an owner_id, the owner's disabled_at must also be null
 * Any failed gate maps to `revoked: true` so the downstream middleware
 * (which only checks `meta.revoked`) rejects the key. This collapses all
 * rejection reasons into one outcome, matching SPEC §5.2.
 *
 * Write operations (createKey, revokeById) also go directly to the account
 * schema for now. In production, these will be delegated to the account
 * service HTTP API once service keys are fully managed there.
 */
export class AccountKeyStore implements KeyStore {
  constructor(private readonly db: PgLike) {}

  async createKey(opts?: { label?: string }): Promise<{
    key: string;
    metadata: KeyMetadata;
  }> {
    const key = generateKey();
    const hash = hashKey(key);
    const id = crypto.randomUUID();
    const label = opts?.label ?? "";
    const prefix = key.slice(0, 8);

    const res = await this.db.query(
      `INSERT INTO ${ACCOUNT_SCHEMA}.api_keys (id, specialist_id, key_hash, key_prefix, label)
       VALUES ($1, NULL, $2, $3, $4)
       RETURNING id, specialist_id, label, created_at, last_used_at, revoked_at, expires_at`,
      [id, hash, prefix, label],
    );

    return { key, metadata: rowToMetadata(res.rows[0]) };
  }

  async getByHash(hash: string): Promise<KeyMetadata | null> {
    const res = await this.db.query(
      `SELECT
         k.id            AS id,
         k.specialist_id AS specialist_id,
         k.label         AS label,
         k.created_at    AS created_at,
         k.last_used_at  AS last_used_at,
         k.revoked_at    AS revoked_at,
         k.expires_at    AS expires_at,
         s.disabled_at   AS specialist_disabled_at,
         s.owner_id      AS owner_id,
         o.disabled_at   AS owner_disabled_at
       FROM ${ACCOUNT_SCHEMA}.api_keys k
       LEFT JOIN ${ACCOUNT_SCHEMA}.specialists s ON s.id = k.specialist_id
       LEFT JOIN ${ACCOUNT_SCHEMA}.specialists o ON o.id = s.owner_id
       WHERE k.key_hash = $1`,
      [hash],
    );
    if (res.rows.length === 0) return null;
    return rowToMetadata(res.rows[0]);
  }

  async listKeys(): Promise<KeyMetadata[]> {
    const res = await this.db.query(
      `SELECT id, specialist_id, label, created_at, last_used_at, revoked_at, expires_at
       FROM ${ACCOUNT_SCHEMA}.api_keys
       ORDER BY created_at DESC`,
    );
    return res.rows.map(rowToMetadata);
  }

  async revokeById(id: string): Promise<KeyMetadata | null> {
    const res = await this.db.query(
      `UPDATE ${ACCOUNT_SCHEMA}.api_keys
       SET revoked_at = now()
       WHERE id = $1 AND revoked_at IS NULL
       RETURNING id, specialist_id, label, created_at, last_used_at, revoked_at, expires_at`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return rowToMetadata(res.rows[0]);
  }

  async touchLastUsed(hash: string): Promise<void> {
    await this.db.query(
      `UPDATE ${ACCOUNT_SCHEMA}.api_keys SET last_used_at = now() WHERE key_hash = $1`,
      [hash],
    );
  }
}

function rowToMetadata(row: Record<string, unknown>): KeyMetadata {
  const revokedAt = row.revoked_at;
  const expiresAt = row.expires_at;
  const specialistDisabled = row.specialist_disabled_at;
  const ownerId = row.owner_id;
  const ownerDisabled = row.owner_disabled_at;

  const keyInvalid =
    revokedAt != null
    || (expiresAt != null && toEpochMs(expiresAt) <= Date.now())
    || specialistDisabled != null
    || (ownerId != null && ownerDisabled != null);

  return {
    id: String(row.id),
    specialistId: typeof row.specialist_id === "string" ? row.specialist_id : null,
    label: typeof row.label === "string" ? row.label : "",
    createdAt: toEpochMs(row.created_at),
    lastUsedAt: row.last_used_at != null ? toEpochMs(row.last_used_at) : null,
    // Collapse all invalid-state reasons into the single `revoked` boolean
    // the downstream middleware checks (SPEC §5.2 — single null return).
    revoked: keyInvalid,
  };
}

function toEpochMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Date.now();
}
