import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { config } from "./config.js";

export { users, epInputs, epResults, processedEvents, processedDeposits, siweNonces, apiKeys, pollFeedback, pollSubscriptions } from "./db/schema.js";

const queryClient = postgres(config.DATABASE_URL);
export const db = drizzle(queryClient);

export async function checkDb(): Promise<boolean> {
  try {
    await db.execute(sql`SELECT 1`);
    return true;
  } catch {
    return false;
  }
}
