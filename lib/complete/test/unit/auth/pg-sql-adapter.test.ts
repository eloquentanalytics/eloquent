/**
 * pg-sql-adapter.test.ts — SPEC §4.1 / §1.2.
 *
 * complete connects to Postgres with pg.Pool (positional $N placeholders,
 * query(text, values) → { rows }). The shared createKeyValidator wants a
 * postgres.js-style tagged-template Sql (sql`...${v}...` → row[]). This
 * adapter bridges the two without adding a postgres.js dependency:
 *
 *   - interpolations become $1, $2, … positional params, in order;
 *   - the literal SQL fragments are joined around them verbatim;
 *   - pool.query(text, values) is invoked once;
 *   - result.rows is returned (the validator reads rows[0]).
 */

import { describe, it, expect } from "vitest";
import { poolToSql } from "../../../src/auth/pg-sql-adapter.js";

interface RecordedQuery {
  text: string;
  values: unknown[] | undefined;
}

function makePool(rows: unknown[]) {
  const calls: RecordedQuery[] = [];
  const pool = {
    query(text: string, values?: unknown[]) {
      calls.push({ text, values });
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  };
  return { pool, calls };
}

describe("poolToSql adapter", () => {
  it("maps a single interpolation to $1 and passes it as a positional param", async () => {
    const { pool, calls } = makePool([{ id: "k1" }]);
    const sql = poolToSql(pool as never);

    const hash = "abc123";
    const rows = await sql`SELECT * FROM account.api_keys WHERE key_hash = ${hash} LIMIT 1`;

    expect(calls).toHaveLength(1);
    expect(calls[0].text).toBe(
      "SELECT * FROM account.api_keys WHERE key_hash = $1 LIMIT 1",
    );
    expect(calls[0].values).toEqual([hash]);
    expect(rows).toEqual([{ id: "k1" }]);
  });

  it("numbers multiple interpolations $1..$N in source order", async () => {
    const { pool, calls } = makePool([]);
    const sql = poolToSql(pool as never);

    await sql`SELECT ${1} AS a, ${"two"} AS b, ${true} AS c`;

    expect(calls[0].text).toBe("SELECT $1 AS a, $2 AS b, $3 AS c");
    expect(calls[0].values).toEqual([1, "two", true]);
  });

  it("handles a template with no interpolations (empty values)", async () => {
    const { pool, calls } = makePool([{ n: 1 }]);
    const sql = poolToSql(pool as never);

    const rows = await sql`SELECT 1`;

    expect(calls[0].text).toBe("SELECT 1");
    expect(calls[0].values).toEqual([]);
    expect(rows).toEqual([{ n: 1 }]);
  });

  it("returns the rows array (the validator reads rows[0])", async () => {
    const row = {
      key_id: "k",
      specialist_id: null,
      revoked_at: null,
      expires_at: null,
    };
    const { pool } = makePool([row]);
    const sql = poolToSql(pool as never);

    const rows = await sql`SELECT 1 WHERE x = ${5}`;
    expect(rows[0]).toEqual(row);
  });

  it("propagates the leading/trailing literal fragments around placeholders", async () => {
    const { pool, calls } = makePool([]);
    const sql = poolToSql(pool as never);

    await sql`A ${1} B ${2} C`;
    expect(calls[0].text).toBe("A $1 B $2 C");
  });
});
