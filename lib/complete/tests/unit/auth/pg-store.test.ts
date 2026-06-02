import { describe, it, expect, beforeEach } from "vitest";
import { PostgresKeyStore } from "../../../src/auth/pg-store.js";
import type { PgLike, PgQueryResult } from "../../../src/auth/pg-store.js";
import { hashKey } from "../../../src/auth/keys.js";

interface Row {
  id: string;
  key_hash: string;
  label: string;
  created_at: Date;
  last_used_at: Date | null;
  revoked: boolean;
}

/** Minimal stateful Postgres mock that understands the store's queries. */
class MockPg implements PgLike {
  rows: Row[] = [];

  async query(text: string, params: unknown[] = []): Promise<PgQueryResult> {
    const sql = text.trim().toUpperCase();

    if (sql.startsWith("CREATE TABLE")) {
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith("INSERT")) {
      const [id, key_hash, label] = params as [string, string, string];
      const row: Row = {
        id,
        key_hash,
        label,
        created_at: new Date(),
        last_used_at: null,
        revoked: false,
      };
      this.rows.push(row);
      return { rows: [project(row)], rowCount: 1 };
    }

    if (sql.startsWith("SELECT") && sql.includes("WHERE KEY_HASH")) {
      const [hash] = params as [string];
      const found = this.rows.find((r) => r.key_hash === hash);
      return { rows: found ? [project(found)] : [], rowCount: found ? 1 : 0 };
    }

    if (sql.startsWith("SELECT")) {
      const sorted = [...this.rows].sort(
        (a, b) => b.created_at.getTime() - a.created_at.getTime(),
      );
      return { rows: sorted.map(project), rowCount: sorted.length };
    }

    if (sql.includes("SET REVOKED")) {
      const [id] = params as [string];
      const found = this.rows.find((r) => r.id === id);
      if (!found) return { rows: [], rowCount: 0 };
      found.revoked = true;
      return { rows: [project(found)], rowCount: 1 };
    }

    if (sql.includes("SET LAST_USED_AT")) {
      const [hash] = params as [string];
      const found = this.rows.find((r) => r.key_hash === hash);
      if (found) found.last_used_at = new Date();
      return { rows: [], rowCount: found ? 1 : 0 };
    }

    throw new Error(`Unhandled SQL in mock: ${text}`);
  }
}

function project(row: Row): Record<string, unknown> {
  return {
    id: row.id,
    label: row.label,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
    revoked: row.revoked,
  };
}

describe("PostgresKeyStore", () => {
  let db: MockPg;
  let store: PostgresKeyStore;

  beforeEach(async () => {
    db = new MockPg();
    store = new PostgresKeyStore(db);
    await store.init();
  });

  it("createKey returns plaintext + metadata and stores hash only", async () => {
    const { key, metadata } = await store.createKey({ label: "ci" });
    expect(key).toMatch(/^eqk-/);
    expect(metadata.label).toBe("ci");
    expect(metadata.revoked).toBe(false);
    expect(metadata.createdAt).toBeTypeOf("number");

    // Only the hash is persisted, never the plaintext.
    expect(db.rows[0].key_hash).toBe(hashKey(key));
    expect(JSON.stringify(db.rows)).not.toContain(key);
  });

  it("getByHash round-trips a created key", async () => {
    const { key, metadata } = await store.createKey();
    const fetched = await store.getByHash(hashKey(key));
    expect(fetched?.id).toBe(metadata.id);
  });

  it("getByHash returns null for unknown hash", async () => {
    expect(await store.getByHash("deadbeef")).toBeNull();
  });

  it("listKeys returns metadata only", async () => {
    const { key } = await store.createKey({ label: "a" });
    const keys = await store.listKeys();
    expect(keys).toHaveLength(1);
    expect(keys[0].label).toBe("a");
    expect(keys[0]).not.toHaveProperty("key_hash");
    expect(JSON.stringify(keys)).not.toContain(key);
  });

  it("revokeById flips revoked and is idempotent", async () => {
    const { metadata } = await store.createKey();
    const first = await store.revokeById(metadata.id);
    expect(first?.revoked).toBe(true);
    const second = await store.revokeById(metadata.id);
    expect(second?.revoked).toBe(true);
  });

  it("revokeById returns null for unknown id", async () => {
    expect(await store.revokeById("nope")).toBeNull();
  });

  it("touchLastUsed sets last_used_at", async () => {
    const { key } = await store.createKey();
    const hash = hashKey(key);
    await store.touchLastUsed(hash);
    const meta = await store.getByHash(hash);
    expect(meta?.lastUsedAt).toBeTypeOf("number");
  });
});
