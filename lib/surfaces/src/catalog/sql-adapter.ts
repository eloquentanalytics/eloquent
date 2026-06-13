/**
 * Live Postgres adapter for the persisted surfaces catalog.
 *
 * `createCatalogStore` (data.ts) is written against a tiny tagged-template `Sql`
 * shape so the unit tests can drive it with a fake. This module supplies the
 * REAL client: a postgres.js connection whose `sql` tagged template already
 * satisfies that shape structurally (it is `(strings, ...values) => Promise<row[]>`),
 * the same pattern account / agents / models use for their own pools.
 *
 * The connection targets the `surfaces.*` tables. The DDL `SET ROLE surfaces`
 * lands them in the `surfaces` schema; the catalog SQL is schema-qualified
 * (`surfaces.surface`, …) so no search_path tweak is required here.
 *
 * Kept import-light on purpose: `postgres` is loaded lazily so the core library
 * (and every offline test) never pulls the driver unless a live catalog is
 * actually wired. When `SURFACES_DATABASE_URL` is unset the site falls back to
 * the in-process registry path and this module is never touched.
 */

import type { Sql } from "./data.js";

/** A live catalog connection: the `Sql` the store needs plus a close handle. */
export interface CatalogConnection {
  sql: Sql;
  /** Close the underlying pool (graceful shutdown / test teardown). */
  close(): Promise<void>;
}

/**
 * Open a postgres.js connection for the catalog and adapt it to the `Sql`
 * shape `createCatalogStore` expects. Lazy-imports the driver so the core stays
 * dep-free for callers that never configure a database.
 */
export async function createCatalogConnection(databaseUrl: string): Promise<CatalogConnection> {
  // Dynamic import: only paid for when a live catalog is configured. The driver
  // is the same `postgres` (postgres.js) account/agents/models already depend on.
  const { default: postgres } = await import("postgres");
  const client = postgres(databaseUrl, {
    // Keep the pool small — the catalog is a low-QPS read path plus boot writes.
    max: 5,
    // postgres.js parses jsonb to objects and timestamps to Date already; the
    // store's row coercion is defensive about both, so no transform needed.
  });

  // The postgres.js client IS a tagged-template `(strings, ...values) => Promise<row[]>`,
  // which is exactly `Sql`. The cast narrows postgres.js's richer type to ours.
  const sql = client as unknown as Sql;

  return {
    sql,
    close: () => client.end({ timeout: 5 }),
  };
}
