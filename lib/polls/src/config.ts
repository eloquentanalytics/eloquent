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

export const config = {
  // Database
  DATABASE_URL: required("DATABASE_URL"),

  // Auth (Auth0)
  AUTH0_SECRET: required("AUTH0_SECRET"),
  AUTH0_DOMAIN: optional("AUTH0_DOMAIN"),
  AUTH0_ISSUER_BASE_URL: optional("AUTH0_ISSUER_BASE_URL"),
  AUTH0_CLIENT_ID: optional("AUTH0_CLIENT_ID"),
  AUTH0_CLIENT_SECRET: optional("AUTH0_CLIENT_SECRET"),
  APP_BASE_URL: optional("APP_BASE_URL", "http://localhost:3000"),
  /** Comma-separated additional origins that may serve the site (e.g. "https://polls.eloquentanalytics.com"). */
  ADDITIONAL_ORIGINS: optional("ADDITIONAL_ORIGINS"),

  // AI Inference (jobs service — formerly "complete")
  /** Base URL for the jobs service (queue-based LLM inference + model registry).
   *  Reads JOBS_BASE_URL; falls back to the deprecated COMPLETE_BASE_URL with a
   *  warning during the compat window. SPEC §3. */
  JOBS_BASE_URL: (() => {
    const v = process.env.JOBS_BASE_URL || process.env.COMPLETE_BASE_URL;
    if (!v) {
      throw new Error(
        "Missing required environment variable: JOBS_BASE_URL (or the deprecated COMPLETE_BASE_URL)"
      );
    }
    if (!process.env.JOBS_BASE_URL && process.env.COMPLETE_BASE_URL) {
      // Log at next-tick so the logger is not yet wired; use stderr to ensure
      // visibility regardless of LOG_LEVEL in case a caller suppresses stdout.
      process.nextTick(() => {
        process.stderr.write(
          JSON.stringify({
            level: "warn",
            msg: "COMPLETE_BASE_URL is deprecated; set JOBS_BASE_URL instead",
            env_var: "COMPLETE_BASE_URL",
          }) + "\n"
        );
      });
    }
    return v;
  })(),
  /** API key this service presents when calling sibling services (e.g. jobs).
   *  Reads ELOQUENT_API_KEY — in the single-box deploy docker-compose injects this
   *  from the per-service secret ELOQUENT_API_KEY__INJECT_FOR_USE_BY_POLLS_SERVICE.
   *  For local dev you can set either name; ELOQUENT_API_KEY wins if both are present. */
  ELOQUENT_API_KEY: process.env.ELOQUENT_API_KEY
    || process.env.ELOQUENT_API_KEY__INJECT_FOR_USE_BY_POLLS_SERVICE
    || (() => { throw new Error("Missing required environment variable: ELOQUENT_API_KEY (or ELOQUENT_API_KEY__INJECT_FOR_USE_BY_POLLS_SERVICE)"); })(),

  // Account service
  ACCOUNT_BASE_URL: required("ACCOUNT_BASE_URL"),
  ACCOUNT_API_KEY: required("ACCOUNT_API_KEY"),
  /** HMAC layer for gated account writes (auth.md §6.1). Optional: without it
   *  the welcome credit / provision / topup / key touches are skipped or fail,
   *  but bearer auth still works. SPEC §3. */
  ACCOUNT_INTERNAL_SECRET: optional("ACCOUNT_INTERNAL_SECRET"),

  // Stripe
  STRIPE_SECRET_KEY: required("STRIPE_SECRET_KEY"),
  STRIPE_WEBHOOK_SECRET: required("STRIPE_WEBHOOK_SECRET"),
  STRIPE_METER_ID: optional("STRIPE_METER_ID"),
  STRIPE_PRICE_ID: optional("STRIPE_PRICE_ID"),
  SERVICE_FEE_RATE: parseFloat(optional("SERVICE_FEE_RATE", "0.10")),

  // SIWE (Sign-In with Ethereum)
  SIWE_DOMAIN: optional("SIWE_DOMAIN"),
  SIWE_STATEMENT: optional("SIWE_STATEMENT", "Sign in to Eloquent Poll"),

  // x402 (on-chain USDC payments)
  X402_FACILITATOR_URL: optional("X402_FACILITATOR_URL"),
  X402_PAY_TO_ADDRESS: optional("X402_PAY_TO_ADDRESS"),
  X402_NETWORK: optional("X402_NETWORK", "base"),

  // Coinbase Developer Platform (CDP) — required for production x402 facilitator
  CDP_API_KEY_ID: optional("CDP_API_KEY_ID"),
  CDP_API_KEY_SECRET: optional("CDP_API_KEY_SECRET"),

  // LiteLLM proxy (model registry)
  LITELLM_BASE_URL: optional("LITELLM_BASE_URL"),

  // Background Jobs
  CRON_SECRET: optional("CRON_SECRET"),

  // Admin provisioning
  ADMIN_SECRET: optional("ADMIN_SECRET"),

  // Environment
  NODE_ENV: optional("NODE_ENV", "development"),

  // Development
  get E2E_TEST_MODE() { return process.env.E2E_TEST_MODE === "true"; },

  // Server
  PORT: parseInt(optional("PORT", "3000"), 10),
};

/**
 * Set of all origins that may serve the site.
 * Includes APP_BASE_URL plus any comma-separated ADDITIONAL_ORIGINS.
 * Used for CORS and auth redirect validation.
 */
export const allowedOrigins: ReadonlySet<string> = new Set(
  [config.APP_BASE_URL, ...config.ADDITIONAL_ORIGINS.split(",")]
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean),
);

/**
 * Returns the request's own origin if it is an allowed origin, otherwise APP_BASE_URL.
 * Behind a reverse proxy (e.g. Caddy on the Droplet), the URL scheme is http even though
 * the external origin is https, so we match on hostname alone and return the matching
 * allowed origin.
 */
export function resolveOrigin(requestUrl: string | URL): string {
  try {
    const { hostname } = typeof requestUrl === "string" ? new URL(requestUrl) : requestUrl;
    for (const o of allowedOrigins) {
      if (new URL(o).hostname === hostname) return o;
    }
  } catch { /* malformed URL — fall through */ }
  return config.APP_BASE_URL;
}
