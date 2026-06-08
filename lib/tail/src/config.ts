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
  DATABASE_URL: required("DATABASE_URL"),
  ELOQUENT_API_KEY: required("ELOQUENT_API_KEY"),

  APP_BASE_URL: optional("APP_BASE_URL", "http://localhost:3000"),
  PORT: parseInt(optional("PORT", "3000"), 10),
  NODE_ENV: optional("NODE_ENV", "development"),

  TAIL_BUFFER_LINES: parseInt(optional("TAIL_BUFFER_LINES", "1000"), 10),
  TAIL_KEEPALIVE_MS: parseInt(optional("TAIL_KEEPALIVE_MS", "15000"), 10),
  TAIL_MAX_CONNECTIONS: parseInt(optional("TAIL_MAX_CONNECTIONS", "20"), 10),
  JOURNAL_PATH: optional("JOURNAL_PATH"),
  TAIL_OWNER_SUBJECT: optional("TAIL_OWNER_SUBJECT"),

  // Auth0 self-hosted OIDC client (SPEC §5). Each Eloquent service has its
  // own Auth0 application — TAIL_AUTH0_CLIENT_ID / TAIL_AUTH0_CLIENT_SECRET
  // are the tail service's credentials. AUTH0_DOMAIN and AUTH0_SECRET are
  // shared across services (same tenant, same cookie-sealing key) so they
  // do not carry a per-service prefix.
  AUTH0_DOMAIN: optional("AUTH0_DOMAIN"),
  TAIL_AUTH0_CLIENT_ID: optional("TAIL_AUTH0_CLIENT_ID"),
  TAIL_AUTH0_CLIENT_SECRET: optional("TAIL_AUTH0_CLIENT_SECRET"),
  AUTH0_SECRET: optional("AUTH0_SECRET"),
  TAIL_OWNER_EMAIL: optional("TAIL_OWNER_EMAIL"),
};
