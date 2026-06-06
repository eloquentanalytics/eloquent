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

  // Stripe — used only for the card-charging Checkout flow + webhook intake.
  STRIPE_SECRET_KEY: required("STRIPE_SECRET_KEY"),
  STRIPE_WEBHOOK_SECRET: required("STRIPE_WEBHOOK_SECRET"),
  SERVICE_FEE_RATE: parseFloat(optional("SERVICE_FEE_RATE", "0.10")),

  // Internal-call gate (§5.4). Unset → gated routes fail closed with 503.
  ACCOUNT_INTERNAL_IP_ALLOWLIST: optional("ACCOUNT_INTERNAL_IP_ALLOWLIST"),
  ACCOUNT_INTERNAL_SECRET: optional("ACCOUNT_INTERNAL_SECRET"),
  INTERNAL_CLOCK_SKEW_SECONDS: parseInt(optional("INTERNAL_CLOCK_SKEW_SECONDS", "300"), 10),
  INTERNAL_TRUST_PROXY: optional("INTERNAL_TRUST_PROXY", "false") === "true",

  // x402 deposit (§6.6). In dev, fall back to the public facilitator.
  X402_FACILITATOR_URL: optional(
    "X402_FACILITATOR_URL",
    process.env.NODE_ENV === "production" ? "" : "https://x402.org/facilitator",
  ),
  X402_RECEIVE_ADDRESS: optional("X402_RECEIVE_ADDRESS"),
  X402_NETWORK: optional("X402_NETWORK", "base"),
  X402_ASSET: optional("X402_ASSET", "USDC"),

  NODE_ENV: optional("NODE_ENV", "development"),
  PORT: parseInt(optional("PORT", "3000"), 10),
};
