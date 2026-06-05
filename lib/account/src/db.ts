import postgres from "postgres";
import { config } from "./config.js";

export const sql = postgres(config.DATABASE_URL);

export async function checkDb(): Promise<boolean> {
  try {
    await sql`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}
