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
       RETURNING id, specialist_id, label, created_at, last_used_at, revoked_at`,
      [id, hash, prefix, label],
    );

    return { key, metadata: rowToMetadata(res.rows[0]) };
  }

  async getByHash(hash: string): Promise<KeyMetadata | null> {
    const res = await this.db.query(
      `SELECT id, specialist_id, label, created_at, last_used_at, revoked_at
       FROM ${ACCOUNT_SCHEMA}.api_keys
       WHERE key_hash = $1`,
      [hash],
    );
    if (res.rows.length === 0) return null;
    return rowToMetadata(res.rows[0]);
  }

  async listKeys(): Promise<KeyMetadata[]> {
    const res = await this.db.query(
      `SELECT id, specialist_id, label, created_at, last_used_at, revoked_at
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
       RETURNING id, specialist_id, label, created_at, last_used_at, revoked_at`,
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
  return {
    id: String(row.id),
    specialistId: typeof row.specialist_id === "string" ? row.specialist_id : null,
    label: typeof row.label === "string" ? row.label : "",
    createdAt: toEpochMs(row.created_at),
    lastUsedAt: row.last_used_at != null ? toEpochMs(row.last_used_at) : null,
    // Account schema uses revoked_at (timestamptz) instead of revoked (boolean)
    revoked: row.revoked_at != null,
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
