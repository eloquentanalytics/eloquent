import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { config } from "./config.js";

export { users, epInputs, epResults, processedEvents, processedDeposits, siweNonces, pollFeedback, pollSubscriptions } from "./db/schema.js";

/**
 * The underlying postgres.js client. Drizzle wraps it for the ORM API, but
 * eloquentsurfaces/auth's KeyValidator needs the raw tagged-template client
 * (SPEC §1.1) — pass `pgClient`, not `db`, to createKeyValidator.
 */
export const pgClient = postgres(config.DATABASE_URL);
export const db = drizzle(pgClient);

export async function checkDb(): Promise<boolean> {
  try {
    await db.execute(sql`SELECT 1`);
    return true;
  } catch {
    return false;
  }
}
