import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

if (process.env.NODE_ENV !== "production") {
  dotenv.config({ path: resolve(__dirname, "../.env.local") });
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optional(name: string, defaultValue = ""): string {
  return process.env[name] || defaultValue;
}

// ---------------------------------------------------------------------------
// Hardcoded constants (SPEC §3 — not env vars in v1)
// ---------------------------------------------------------------------------

/** Scheduler check interval (ms). */
export const SCHEDULER_TICK_MS = 15_000;

/** Hard ceiling on per-run timeout (5 minutes). */
export const MAX_TIMEOUT_MS = 300_000;

/** WASM linear memory cap (64 MB), server-wide. */
export const WASM_MEMORY_LIMIT = 67_108_864;

/** Per-run cap on console log entries. */
export const MAX_CONSOLE_LOG_ENTRIES = 1_000;

/** Default per-run timeout for new definitions. */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** Default hold amount per run (in mills, 0.001 cent). */
export const DEFAULT_HOLD_COST_MILLS = 100;

// ---------------------------------------------------------------------------
// Environment configuration (SPEC §3)
// ---------------------------------------------------------------------------

export const config = {
  DATABASE_URL: required("DATABASE_URL"),
  ACCOUNT_BASE_URL: required("ACCOUNT_BASE_URL"),
  ACCOUNT_API_KEY: required("ACCOUNT_API_KEY"),
  ELOQUENT_API_KEY: required("ELOQUENT_API_KEY"),

  AUTH0_DOMAIN: required("AUTH0_DOMAIN"),
  AUTH0_CLIENT_ID: required("AUTH0_CLIENT_ID"),
  AUTH0_CLIENT_SECRET: required("AUTH0_CLIENT_SECRET"),
  AUTH0_SECRET: required("AUTH0_SECRET"),

  APP_BASE_URL: optional("APP_BASE_URL", "http://localhost:3000"),
  AGENTS_SCHEDULER_ENABLED: optional("AGENTS_SCHEDULER_ENABLED", "true") === "true",
  PORT: parseInt(optional("PORT", "3000"), 10),
  NODE_ENV: optional("NODE_ENV", "development"),

  // Optional HMAC layer for gated account writes (auth.md §6.1, SPEC §4.5).
  // Without it, createHold/settleHold/releaseHold/disableSpecialist/
  // createAgentSpecialist throw AccountClientError(0, "internal secret
  // not configured") synchronously and call sites return 502.
  ACCOUNT_INTERNAL_SECRET: optional("ACCOUNT_INTERNAL_SECRET"),

  AXIOM_TOKEN: optional("AXIOM_TOKEN"),
  AXIOM_DATASET: optional("AXIOM_DATASET"),
};
