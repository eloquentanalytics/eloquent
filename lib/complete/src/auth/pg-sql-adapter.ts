/**
 * pg.Pool → postgres.js-style tagged-template Sql adapter (SPEC §1.2, §4.1).
 *
 * complete connects to Postgres with `pg.Pool` (positional `$N`
 * placeholders, `query(text, values) -> { rows }`). The shared
 * `createKeyValidator` from `eloquentsurfaces/auth` wants a postgres.js
 * tagged-template client (`sql`...${v}...`` -> `Promise<row[]>`).
 *
 * This adapter bridges the two WITHOUT pulling in a `postgres.js`
 * dependency: a tagged-template call is rewritten into a `{ text, values }`
 * pair (interpolations become `$1, $2, …` in source order, the literal
 * fragments are joined verbatim around them), `pool.query` runs it once,
 * and `result.rows` is returned. The validator only ever reads `rows[0]`.
 */

import type { Sql } from "eloquentsurfaces/auth";

/** The minimal pg.Pool surface the adapter needs. */
export interface PgQueryable {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: unknown[]; rowCount: number | null }>;
}

/**
 * Wrap a `pg.Pool` (or anything with a `query(text, values)` method) as a
 * tagged-template `Sql` callable accepted by `createKeyValidator`.
 */
export function poolToSql(pool: PgQueryable): Sql {
  return (strings: TemplateStringsArray, ...values: unknown[]) => {
    // Rebuild the SQL text with $1..$N in place of the interpolations.
    let text = strings[0] ?? "";
    for (let i = 0; i < values.length; i++) {
      text += `$${i + 1}` + (strings[i + 1] ?? "");
    }
    return pool.query(text, values).then((res) => res.rows);
  };
}
