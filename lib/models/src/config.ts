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

/** In-memory cache TTL for registry queries (1 hour). */
export const CACHE_TTL_MS = 3_600_000;

/** Maximum models returned per list request. */
export const MAX_PAGE_SIZE = 500;

/** Default models returned per list request. */
export const DEFAULT_PAGE_SIZE = 100;

/** Default targetSize for ad-hoc tag queries. */
export const PRESET_TARGET_SIZE = 20;

// ---------------------------------------------------------------------------
// Environment configuration (SPEC §3)
// ---------------------------------------------------------------------------

export const config = {
  DATABASE_URL: required("DATABASE_URL"),
  ACCOUNT_BASE_URL: required("ACCOUNT_BASE_URL"),
  ACCOUNT_API_KEY: required("ACCOUNT_API_KEY"),
  /** Optional HMAC layer for gated account writes (SPEC §3, auth.md §6.1). */
  ACCOUNT_INTERNAL_SECRET: optional("ACCOUNT_INTERNAL_SECRET"),
  ELOQUENT_API_KEY: required("ELOQUENT_API_KEY"),

  AUTH0_DOMAIN: required("AUTH0_DOMAIN"),
  AUTH0_CLIENT_ID: required("AUTH0_CLIENT_ID"),
  AUTH0_CLIENT_SECRET: required("AUTH0_CLIENT_SECRET"),
  AUTH0_SECRET: required("AUTH0_SECRET"),

  APP_BASE_URL: optional("APP_BASE_URL", "http://localhost:3000"),
  PORT: parseInt(optional("PORT", "3000"), 10),
  NODE_ENV: optional("NODE_ENV", "development"),
};
