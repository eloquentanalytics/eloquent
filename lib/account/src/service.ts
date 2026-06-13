import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Hono } from "hono";
import Stripe from "stripe";
import postgres from "postgres";
import { createLogger, type Logger } from "eloquentsurfaces";
import { createAccountApp } from "./app.js";
import { ensureSchema } from "./schema.js";

export interface CreateAppOptions {
  /**
   * Shared pino logger; threaded into `createAccountApp` so the root
   * `requestLogger` middleware + `onError` handler emit through the same
   * instance bound at startup via `setDefaultSinkLogger` (see index.ts).
   * When omitted, `createAccountApp` falls back to a fresh default logger.
   */
  logger?: Logger;
}

export interface ServiceModule {
  name: "account";
  createApp(env: NodeJS.ProcessEnv, opts?: CreateAppOptions): Promise<Hono>;
}

const service: ServiceModule = {
  name: "account" as const,

  async createApp(
    env: NodeJS.ProcessEnv,
    opts: CreateAppOptions = {},
  ): Promise<Hono> {
    // Resolve the logger up-front so the startup warnings below emit through
    // the same instance the rest of the app uses. When the host supplies
    // `opts.logger`, every log line shares its base fields (typically
    // `service: "account"`); otherwise we mint a fresh default.
    const log = opts.logger ?? createLogger({ service: "account" });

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
    // SPEC §16.5: enforce entropy floor early so the error message is clear
    // at startup rather than surfacing inside iron-webcrypto as a crypto error.
    if (auth0Secret.length < 32) {
      throw new Error("AUTH0_SECRET must be at least 32 characters (SPEC §16.5 entropy floor)");
    }

    const internalIpAllowlist = env.ACCOUNT_INTERNAL_IP_ALLOWLIST ?? "";
    const internalSecret = env.ACCOUNT_INTERNAL_SECRET ?? "";
    if (!internalIpAllowlist) {
      log.warn(
        { reason: "ACCOUNT_INTERNAL_IP_ALLOWLIST unset" },
        "internal_gate_not_configured",
      );
    }
    if (!internalSecret) {
      log.warn(
        { reason: "ACCOUNT_INTERNAL_SECRET unset" },
        "internal_gate_not_configured",
      );
    }

    const inProd = env.NODE_ENV === "production";
    const x402FacilitatorUrl = env.X402_FACILITATOR_URL
      ?? (inProd ? "" : "https://x402.org/facilitator");
    const x402ReceiveAddress = env.X402_RECEIVE_ADDRESS ?? "";
    if (!x402FacilitatorUrl) {
      log.warn(
        { reason: "X402_FACILITATOR_URL unset" },
        "x402_deposit_not_configured",
      );
    }
    if (!x402ReceiveAddress) {
      log.warn(
        { reason: "X402_RECEIVE_ADDRESS unset" },
        "x402_deposit_not_configured",
      );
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
      log.warn(
        { reason: "E2E_TEST_MODE=true" },
        "e2e_test_routes_exposed",
      );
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
      logger: log,
    });
  },
};

export default service;
