import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

if (process.env.NODE_ENV !== "production") {
  dotenv.config({ path: resolve(__dirname, "../.env.local") });
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
}

function optional(name: string, defaultValue = ""): string {
  return process.env[name] || defaultValue;
}

export const config = {
  DATABASE_URL: required("DATABASE_URL"),
  ELOQUENT_API_KEY: required("ELOQUENT_API_KEY"),

  // Primary env vars (SPEC §6). Deprecated COMPLETE_* fallback is handled
  // in service.ts via resolveJobsEnv — not surfaced here to keep config.ts clean.
  JOBS_BASE_URL: optional("JOBS_BASE_URL"),
  JOBS_API_KEY: optional("JOBS_API_KEY"),
  JOBS_SPECIALIST_ID: optional("JOBS_SPECIALIST_ID"),

  APP_BASE_URL: optional("APP_BASE_URL", "http://localhost:3000"),
  PORT: parseInt(optional("PORT", "3000"), 10),
  NODE_ENV: optional("NODE_ENV", "development"),

  LOOKUP_SCHEDULER_ENABLED: optional("LOOKUP_SCHEDULER_ENABLED", "true") === "true",
  LOOKUP_SCHEDULER_INTERVAL_MS: parseInt(optional("LOOKUP_SCHEDULER_INTERVAL_MS", "60000"), 10),
  LOOKUP_SCHEDULER_BATCH_SIZE: parseInt(optional("LOOKUP_SCHEDULER_BATCH_SIZE", "10"), 10),
  LOOKUP_MAX_ASSESSMENT_COST_USD: parseFloat(optional("LOOKUP_MAX_ASSESSMENT_COST_USD", "0.50")),
  LOOKUP_DEFAULT_MODEL: optional("LOOKUP_DEFAULT_MODEL", "claude-sonnet-4"),

  // Optional account service integration (SPEC §7.2 touchLastUsed).
  // Both BASE_URL and API_KEY must be set to enable the touch path.
  ACCOUNT_BASE_URL: optional("ACCOUNT_BASE_URL"),
  ACCOUNT_API_KEY: optional("ACCOUNT_API_KEY"),
  // Reserved for future gated endpoints (auth.md §6.1 HMAC layer).
  ACCOUNT_INTERNAL_SECRET: optional("ACCOUNT_INTERNAL_SECRET"),
};
