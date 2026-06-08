import { setStore } from "dialai";
import { createPostgresStore } from "dialai/store-postgres";
import { runMigrations } from "dialai/migrations";
import { config } from "../../config.js";
import { log } from "../logger.js";

let initialized = false;

export async function initDialai(): Promise<void> {
  if (initialized) return;

  // Run dialai migrations to create internal tables
  await runMigrations(config.DATABASE_URL);

  // Create and set the PostgreSQL store
  const store = createPostgresStore(config.DATABASE_URL);
  setStore(store);

  initialized = true;
  log.info("dialai_store_initialized");
}
