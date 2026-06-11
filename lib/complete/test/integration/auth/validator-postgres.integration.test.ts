/**
 * validator-postgres.integration.test.ts — SPEC §1.2 / §4.1.
 *
 * Exercises the real wiring against a live Postgres: the pg.Pool →
 * tagged-template Sql adapter (poolToSql) feeding the shared
 * createKeyValidator. Reads go through the documented cross-schema
 * SELECT on account.api_keys (the complete role has SELECT there).
 *
 * Skipped unless DATABASE_URL is set. Locally:
 *   postgresql://complete:smsbot@localhost:5432/dial
 * Seeds and cleans up its own account.api_keys row (the test connects as
 * a superuser-capable role when DATABASE_URL points there; against the
 * read-only complete role the seed step is skipped and only the
 * not-found path is asserted).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { createKeyValidator, hashKey, type Sql } from "eloquentsurfaces/auth";
import { poolToSql } from "../../../src/auth/pg-sql-adapter.js";

const DATABASE_URL = process.env.DATABASE_URL;

function isLocal(url: string): boolean {
  return /@(localhost|127\.0\.0\.1)[:/]/.test(url);
}

describe.skipIf(!DATABASE_URL)("poolToSql + createKeyValidator (integration)", () => {
  let pool: pg.Pool;
  let sql: Sql;
  let canWrite = false;
  const TOKEN = "eqk-integration-validator-token";
  const HASH = hashKey(TOKEN);
  let seededId: string | null = null;

  beforeAll(async () => {
    pool = new pg.Pool({
      connectionString: DATABASE_URL!,
      ssl: isLocal(DATABASE_URL!) ? false : { rejectUnauthorized: false },
    });
    sql = poolToSql(pool);

    // Best-effort seed: only possible if this connection can INSERT into
    // account.api_keys (a superuser-capable DATABASE_URL). The hot-path
    // complete role is SELECT-only, so we degrade to the not-found path.
    try {
      const res = await pool.query(
        `INSERT INTO account.api_keys (key_hash, label)
         VALUES ($1, $2)
         RETURNING id`,
        [HASH, "complete-integration"],
      );
      seededId = res.rows[0]?.id ?? null;
      canWrite = seededId != null;
    } catch {
      canWrite = false;
    }
  });

  afterAll(async () => {
    if (seededId) {
      try {
        await pool.query(`DELETE FROM account.api_keys WHERE id = $1`, [seededId]);
      } catch {
        /* ignore cleanup failure */
      }
    }
    await pool.end();
  });

  it("returns null for an unknown key (prefix-valid, no row)", async () => {
    const validator = createKeyValidator({ db: sql, schema: "account" });
    const result = await validator.validate("eqk-definitely-not-in-the-db-xyz");
    expect(result).toBeNull();
  });

  it("rejects a non-eqk- token without querying the DB", async () => {
    const validator = createKeyValidator({ db: sql, schema: "account" });
    const result = await validator.validate("sk-not-a-platform-key");
    expect(result).toBeNull();
  });

  it("validates a seeded service key via the adapter (when writable)", async () => {
    if (!canWrite) {
      // Read-only complete role: the seed could not run. The query path is
      // still covered by the not-found case above.
      return;
    }
    const validator = createKeyValidator({ db: sql, schema: "account" });
    const result = await validator.validate(TOKEN);
    expect(result).not.toBeNull();
    expect(result!.isMaster).toBe(false);
    // A service key has no specialist.
    expect(result!.specialistId).toBeNull();
  });
});
