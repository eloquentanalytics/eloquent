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

  // Stripe
  STRIPE_SECRET_KEY: required("STRIPE_SECRET_KEY"),
  STRIPE_WEBHOOK_SECRET: required("STRIPE_WEBHOOK_SECRET"),
  STRIPE_METER_ID: optional("STRIPE_METER_ID"),
  STRIPE_PRICE_ID: optional("STRIPE_PRICE_ID"),
  SERVICE_FEE_RATE: parseFloat(optional("SERVICE_FEE_RATE", "0.10")),

  // Environment
  NODE_ENV: optional("NODE_ENV", "development"),

  // Server
  PORT: parseInt(optional("PORT", "3000"), 10),
};
