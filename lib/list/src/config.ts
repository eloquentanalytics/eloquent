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

  // Optional AccountClient for touchLastUsed (SPEC §8.1, auth.md §3.4).
  // Not required — list functions fully without it. Compose follow-up.
  ACCOUNT_BASE_URL: optional("ACCOUNT_BASE_URL"),
  ACCOUNT_API_KEY: optional("ACCOUNT_API_KEY"),
  ACCOUNT_INTERNAL_SECRET: optional("ACCOUNT_INTERNAL_SECRET"),

  COMPLETE_BASE_URL: optional("COMPLETE_BASE_URL"),
  COMPLETE_API_KEY: optional("COMPLETE_API_KEY"),
  COMPLETE_SPECIALIST_ID: optional("COMPLETE_SPECIALIST_ID"),

  POLLS_BASE_URL: optional("POLLS_BASE_URL"),
  POLLS_API_KEY: optional("POLLS_API_KEY"),

  APP_BASE_URL: optional("APP_BASE_URL", "http://localhost:3000"),
  PORT: parseInt(optional("PORT", "3000"), 10),
  NODE_ENV: optional("NODE_ENV", "development"),

  LIST_DISCOVERY_MODEL: optional("LIST_DISCOVERY_MODEL", "claude-sonnet-4"),
  LIST_DEDUP_MODEL: optional("LIST_DEDUP_MODEL", "claude-sonnet-4"),
  LIST_DEDUP_CONFIDENCE_THRESHOLD: parseFloat(optional("LIST_DEDUP_CONFIDENCE_THRESHOLD", "0.7")),
  LIST_JUDGE_PANEL_SIZE: parseInt(optional("LIST_JUDGE_PANEL_SIZE", "3"), 10),
  LIST_JUDGE_ACCEPT_THRESHOLD: parseFloat(optional("LIST_JUDGE_ACCEPT_THRESHOLD", "0.7")),
  LIST_JUDGE_MAX_CANDIDATES: parseInt(optional("LIST_JUDGE_MAX_CANDIDATES", "20"), 10),
  LIST_DEDUP_MAX_PAIRS: parseInt(optional("LIST_DEDUP_MAX_PAIRS", "20"), 10),
  LIST_PROMPT_POSITIVE_K: parseInt(optional("LIST_PROMPT_POSITIVE_K", "8"), 10),
  LIST_PROMPT_NEGATIVE_K: parseInt(optional("LIST_PROMPT_NEGATIVE_K", "4"), 10),
  LIST_PROMPT_EXAMPLES_CHAR_BUDGET: parseInt(optional("LIST_PROMPT_EXAMPLES_CHAR_BUDGET", "2000"), 10),
  LIST_REMOVAL_BATCH_SIZE: parseInt(optional("LIST_REMOVAL_BATCH_SIZE", "25"), 10),
  LIST_SCHEDULER_ENABLED: optional("LIST_SCHEDULER_ENABLED", "true") === "true",
  LIST_SCHEDULER_INTERVAL_MS: parseInt(optional("LIST_SCHEDULER_INTERVAL_MS", "60000"), 10),
  LIST_SCHEDULER_BATCH_SIZE: parseInt(optional("LIST_SCHEDULER_BATCH_SIZE", "5"), 10),
  LIST_MAX_RUN_COST_USD: parseFloat(optional("LIST_MAX_RUN_COST_USD", "5.00")),
};
