import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { PostgresKeyStore, KEY_TABLE } from "../../../src/auth/pg-store.js";
import { hashKey } from "../../../src/auth/keys.js";

const DATABASE_URL = process.env.DATABASE_URL;

function isLocal(url: string): boolean {
  return /@(localhost|127\.0\.0\.1)[:/]/.test(url);
}

describe.skipIf(!DATABASE_URL)("PostgresKeyStore integration", () => {
  let pool: pg.Pool;
  let store: PostgresKeyStore;
  const createdIds: string[] = [];

  beforeAll(async () => {
    pool = new pg.Pool({
      connectionString: DATABASE_URL!,
      ssl: isLocal(DATABASE_URL!) ? false : { rejectUnauthorized: false },
    });
    store = new PostgresKeyStore(pool);
    await store.init();
  });

  afterAll(async () => {
    if (createdIds.length > 0) {
      await pool.query(
        `DELETE FROM ${KEY_TABLE} WHERE id = ANY($1::uuid[])`,
        [createdIds],
      );
    }
    await pool.end();
  });

  it("issues into the eloquentcomplete schema and reads back by hash", async () => {
    const { key, metadata } = await store.createKey({ label: "integration" });
    createdIds.push(metadata.id);
    expect(key).toMatch(/^eqk-/);

    const fetched = await store.getByHash(hashKey(key));
    expect(fetched?.id).toBe(metadata.id);
    expect(fetched?.revoked).toBe(false);
  });

  it("revokes idempotently", async () => {
    const { metadata } = await store.createKey({ label: "to-revoke" });
    createdIds.push(metadata.id);

    const first = await store.revokeById(metadata.id);
    expect(first?.revoked).toBe(true);
    const second = await store.revokeById(metadata.id);
    expect(second?.revoked).toBe(true);
  });

  it("listKeys never exposes the hash column", async () => {
    const keys = await store.listKeys();
    for (const k of keys) {
      expect(k).not.toHaveProperty("key_hash");
    }
  });
});
