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

  // AI Inference (EloquentProxy)
  /** EloquentProxy base URL for queue-based LLM inference */
  PROXY_BASE_URL: required("PROXY_BASE_URL"),
  /** EloquentProxy API key (bearer token) */
  PROXY_API_KEY: required("PROXY_API_KEY"),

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

  // Axiom logging
  AXIOM_TOKEN: optional("AXIOM_TOKEN"),
  AXIOM_DATASET: optional("AXIOM_DATASET", "eloquentpolls"),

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
 * Behind a reverse proxy (Render), the URL scheme is http even though the external
 * origin is https, so we match on hostname alone and return the matching allowed origin.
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
