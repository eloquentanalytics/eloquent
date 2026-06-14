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
  // Boot-time validators: required() throws at import if the var is absent.
  // The values themselves are re-read by service.ts from process.env directly.
  DATABASE_URL: required("DATABASE_URL"),
  ELOQUENT_API_KEY: required("ELOQUENT_API_KEY"),

  // PORT is the only value consumed via config.X (by index.ts).
  // All other env vars are parsed by service.ts — see SPEC §6.
  PORT: parseInt(optional("PORT", "3000"), 10),
};
