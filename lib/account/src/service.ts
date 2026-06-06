import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Hono } from "hono";
import Stripe from "stripe";
import postgres from "postgres";
import { createAccountApp } from "./app.js";
import { ensureSchema } from "./schema.js";

export interface ServiceModule {
  name: "account";
  createApp(env: NodeJS.ProcessEnv): Promise<Hono>;
}

const service: ServiceModule = {
  name: "account" as const,

  async createApp(env: NodeJS.ProcessEnv): Promise<Hono> {
    const databaseUrl = env.DATABASE_URL;
    if (!databaseUrl) throw new Error("Missing DATABASE_URL");

    const stripeSecretKey = env.STRIPE_SECRET_KEY;
    if (!stripeSecretKey) throw new Error("Missing STRIPE_SECRET_KEY");

    const stripeWebhookSecret = env.STRIPE_WEBHOOK_SECRET;
    if (!stripeWebhookSecret) throw new Error("Missing STRIPE_WEBHOOK_SECRET");

    const internalIpAllowlist = env.ACCOUNT_INTERNAL_IP_ALLOWLIST ?? "";
    const internalSecret = env.ACCOUNT_INTERNAL_SECRET ?? "";
    if (!internalIpAllowlist) {
      console.warn("account: internal gate not configured — gated routes will return 503 (ACCOUNT_INTERNAL_IP_ALLOWLIST unset)");
    }
    if (!internalSecret) {
      console.warn("account: internal gate not configured — gated routes will return 503 (ACCOUNT_INTERNAL_SECRET unset)");
    }

    const inProd = env.NODE_ENV === "production";
    const x402FacilitatorUrl = env.X402_FACILITATOR_URL
      ?? (inProd ? "" : "https://x402.org/facilitator");
    const x402ReceiveAddress = env.X402_RECEIVE_ADDRESS ?? "";
    if (!x402FacilitatorUrl) {
      console.warn("account: x402 deposit not configured — POST /api/deposit will return 503 (X402_FACILITATOR_URL unset)");
    }
    if (!x402ReceiveAddress) {
      console.warn("account: x402 deposit not configured — POST /api/deposit will return 503 (X402_RECEIVE_ADDRESS unset)");
    }

    const sql = postgres(databaseUrl);
    const stripe = new Stripe(stripeSecretKey, {
      apiVersion: "2025-02-24.acacia" as Stripe.LatestApiVersion,
    });

    await ensureSchema(sql);

    // web/ sits beside src/ (dev) and dist/ (prod): from src/service.ts or
    // dist/service.js, "../web" resolves to lib/account/web in both layouts.
    const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "web");
    const baseUrl = env.PUBLIC_URL ?? env.ACCOUNT_BASE_URL ?? `http://localhost:${env.PORT ?? "3000"}`;
    const serveWeb = (env.ACCOUNT_SERVE_WEB ?? "true") !== "false";

    return createAccountApp({
      db: sql,
      stripe,
      stripeWebhookSecret,
      serviceFeeRate: parseFloat(env.SERVICE_FEE_RATE ?? "0.10"),
      internalIpAllowlist,
      internalSecret,
      internalClockSkewSeconds: parseInt(env.INTERNAL_CLOCK_SKEW_SECONDS ?? "300", 10),
      internalTrustProxy: (env.INTERNAL_TRUST_PROXY ?? "false") === "true",
      x402FacilitatorUrl,
      x402ReceiveAddress,
      x402Network: env.X402_NETWORK ?? "base",
      x402Asset: env.X402_ASSET ?? "USDC",
      web: serveWeb
        ? {
            baseUrl,
            serviceName: "Eloquent Account",
            // GET / serves the agent dist; humans are steered to /app, served
            // as static files from the human dir below (not as a Distribution).
            distributionDirs: {
              agent: join(webRoot, "agent"),
            },
            humanWebDir: join(webRoot, "human"),
          }
        : undefined,
    });
  },
};

export default service;
