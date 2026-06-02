import { randomUUID } from "node:crypto";
import { generateKey, hashKey } from "./keys.js";
import type { KeyMetadata, KeyStore } from "./store.js";

export const KEY_SCHEMA = "eloquentcomplete";
export const KEY_TABLE = `${KEY_SCHEMA}.api_keys`;

export interface PgQueryResult {
  rows: Record<string, unknown>[];
  rowCount: number | null;
}

/** Minimal Postgres surface (satisfied by `pg.Pool`) for DI / testing. */
export interface PgLike {
  query(text: string, params?: unknown[]): Promise<PgQueryResult>;
}

export class PostgresKeyStore implements KeyStore {
  constructor(private readonly db: PgLike) {}

  /**
   * Ensure the api_keys table exists. The `eloquentcomplete` schema, the
   * owning role, and cross-schema grants are provisioned out-of-band by
   * db/eloquentcomplete-bootstrap.sql; the app only owns its own table.
   */
  async init(): Promise<void> {
    await this.db.query(
      `CREATE TABLE IF NOT EXISTS ${KEY_TABLE} (
        id           uuid PRIMARY KEY,
        key_hash     text NOT NULL UNIQUE,
        label        text NOT NULL DEFAULT '',
        created_at   timestamptz NOT NULL DEFAULT now(),
        last_used_at timestamptz,
        revoked      boolean NOT NULL DEFAULT false
      )`,
    );
  }

  async createKey(opts?: { label?: string }): Promise<{
    key: string;
    metadata: KeyMetadata;
  }> {
    const key = generateKey();
    const hash = hashKey(key);
    const id = randomUUID();
    const label = opts?.label ?? "";

    const res = await this.db.query(
      `INSERT INTO ${KEY_TABLE} (id, key_hash, label)
       VALUES ($1, $2, $3)
       RETURNING id, label, created_at, last_used_at, revoked`,
      [id, hash, label],
    );

    return { key, metadata: rowToMetadata(res.rows[0]) };
  }

  async getByHash(hash: string): Promise<KeyMetadata | null> {
    const res = await this.db.query(
      `SELECT id, label, created_at, last_used_at, revoked
       FROM ${KEY_TABLE}
       WHERE key_hash = $1`,
      [hash],
    );
    if (res.rows.length === 0) return null;
    return rowToMetadata(res.rows[0]);
  }

  async listKeys(): Promise<KeyMetadata[]> {
    const res = await this.db.query(
      `SELECT id, label, created_at, last_used_at, revoked
       FROM ${KEY_TABLE}
       ORDER BY created_at DESC`,
    );
    return res.rows.map(rowToMetadata);
  }

  async revokeById(id: string): Promise<KeyMetadata | null> {
    const res = await this.db.query(
      `UPDATE ${KEY_TABLE}
       SET revoked = true
       WHERE id = $1
       RETURNING id, label, created_at, last_used_at, revoked`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return rowToMetadata(res.rows[0]);
  }

  async touchLastUsed(hash: string): Promise<void> {
    await this.db.query(
      `UPDATE ${KEY_TABLE} SET last_used_at = now() WHERE key_hash = $1`,
      [hash],
    );
  }
}

function rowToMetadata(row: Record<string, unknown>): KeyMetadata {
  return {
    id: String(row.id),
    label: typeof row.label === "string" ? row.label : "",
    createdAt: toEpochMs(row.created_at),
    lastUsedAt: row.last_used_at != null ? toEpochMs(row.last_used_at) : null,
    revoked: row.revoked === true || row.revoked === "true",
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
