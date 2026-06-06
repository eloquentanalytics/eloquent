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

    // Auth0 / web session — required so the web gate (SPEC §13.5) has
    // something to redirect to. Headless deployments that don't serve the
    // web shells could relax these, but the canonical service runs both.
    const auth0Domain = env.AUTH0_DOMAIN;
    if (!auth0Domain) throw new Error("Missing AUTH0_DOMAIN");
    const auth0ClientId = env.AUTH0_CLIENT_ID;
    if (!auth0ClientId) throw new Error("Missing AUTH0_CLIENT_ID");
    const auth0ClientSecret = env.AUTH0_CLIENT_SECRET;
    if (!auth0ClientSecret) throw new Error("Missing AUTH0_CLIENT_SECRET");
    const auth0Secret = env.AUTH0_SECRET;
    if (!auth0Secret) throw new Error("Missing AUTH0_SECRET");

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

    // web/ is bundled INSIDE src/ (dev) and copied INTO dist/ at build time
    // (`npm run build` runs tsc then mirrors src/web → dist/web). From either
    // src/service.ts or dist/service.js the relative path is the same.
    const webRoot = join(dirname(fileURLToPath(import.meta.url)), "web");
    // APP_BASE_URL is the canonical Auth0-registered URL. Falls back to the
    // older PUBLIC_URL / ACCOUNT_BASE_URL env names so existing deployments
    // don't break before this var is set.
    const baseUrl = env.APP_BASE_URL ?? env.PUBLIC_URL ?? env.ACCOUNT_BASE_URL ?? `http://localhost:${env.PORT ?? "3000"}`;
    const serveWeb = (env.ACCOUNT_SERVE_WEB ?? "true") !== "false";
    const secureCookies = env.NODE_ENV === "production";
    // E2E_TEST_MODE is the safety boundary for the dev/test login routes
    // (SPEC §13.5 carve-out). Production deployments must never set this; if
    // it leaks into prod the worst case is a 403 from a misconfigured shell
    // — but the comparison below makes accidental "1"/"yes" values inert.
    const e2eTestMode = env.E2E_TEST_MODE === "true";
    if (e2eTestMode) {
      console.warn("account: E2E_TEST_MODE=true — /dev-login and /api/auth/test-login are exposed (do NOT use in production)");
    }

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
      auth0Domain,
      auth0ClientId,
      auth0ClientSecret,
      auth0Secret,
      appBaseUrl: baseUrl,
      secureCookies,
      e2eTestMode,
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
