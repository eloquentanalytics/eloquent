import { Hono } from "hono";
import type postgres from "postgres";
import type Stripe from "stripe";
import { createAuthMiddleware, createRequireOwner } from "./middleware/auth.js";
import { createInternalGate } from "./middleware/internal-gate.js";
import { createWebGateMiddleware } from "./middleware/web-gate.js";
import { createHealthRoutes } from "./routes/health.js";
import { createSpecialistRoutes } from "./routes/specialists.js";
import { createKeyRoutes } from "./routes/keys.js";
import { createBillingRoutes } from "./routes/billing.js";
import { createDepositRoutes } from "./routes/deposit.js";
import { createWebhookRoutes } from "./routes/webhooks.js";
import { createAuthRoutes } from "./routes/auth.js";
import { mountAccountWeb, type AccountWebOptions } from "./web/mount.js";

export interface AppDeps {
  db: postgres.Sql;
  stripe: Stripe;
  stripeWebhookSecret: string;
  serviceFeeRate: number;
  internalIpAllowlist: string;
  internalSecret: string;
  internalClockSkewSeconds: number;
  internalTrustProxy: boolean;
  x402FacilitatorUrl: string;
  x402ReceiveAddress: string;
  x402Network: string;
  x402Asset: string;
  /** Auth0 tenant domain (e.g. `eloquent.us.auth0.com`). */
  auth0Domain: string;
  /** Auth0 application client id. */
  auth0ClientId: string;
  /** Auth0 application client secret. */
  auth0ClientSecret: string;
  /** Secret used to seal the session cookie (iron-webcrypto). */
  auth0Secret: string;
  /** Canonical base URL of this deployment; must match Auth0 callback. */
  appBaseUrl: string;
  /** When true, Set-Cookie includes `; Secure`. Defaults to true. */
  secureCookies?: boolean;
  /**
   * When true, exposes `GET /dev-login` and `POST /api/auth/test-login` for
   * Playwright e2e runs. Always false in production. See routes/auth.ts.
   */
  e2eTestMode?: boolean;
  /**
   * When set, the agent + human web surfaces are mounted on the same app via
   * eloquentsurfaces (SPEC §13). Omit to run a headless JSON-only service.
   */
  web?: AccountWebOptions;
}

export function createAccountApp(deps: AppDeps): Hono {
  const {
    db,
    stripe,
    stripeWebhookSecret,
    serviceFeeRate,
    internalIpAllowlist,
    internalSecret,
    internalClockSkewSeconds,
    internalTrustProxy,
    x402FacilitatorUrl,
    x402ReceiveAddress,
    x402Network,
    x402Asset,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    auth0Secret,
    appBaseUrl,
    secureCookies = true,
    e2eTestMode = false,
  } = deps;

  const app = new Hono();

  app.onError((err, c) => {
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: "error",
      service: "account",
      error: err.message,
      stack: err.stack,
    }));
    return c.json({ error: "Internal server error" }, 500);
  });

  const internalGate = createInternalGate({
    ipAllowlist: internalIpAllowlist,
    secret: internalSecret,
    clockSkewSeconds: internalClockSkewSeconds,
    trustProxy: internalTrustProxy,
  });
  const requireOwner = createRequireOwner(db);

  // ---- Mount order (SPEC §13.5) -------------------------------------------
  //
  //   1. onError (above)
  //   2. Health         — public
  //   3. Webhooks       — Stripe signature, no auth
  //   4. Auth routes    — public OAuth login / callback / me / logout
  //   5. Web gate       — guards /, /app, /app/ only (HTML shells)
  //   6. API bearer     — guards /api/specialists/*, /api/keys/*, /api/billing/*
  //   7. API routes
  //   8. mountAccountWeb — surfaces at /, static /app/* and /_agent/*
  //
  // The web gate sits between the auth routes and the static handler so an
  // unauthenticated browser request to /app/ is redirected to /api/auth/login
  // before the static handler ever has a chance to serve index.html.

  // (2) Health (public, no auth).
  app.route("/", createHealthRoutes(db));

  // (3) Webhooks (Stripe signature, no bearer auth — mounted before the
  // bearer middleware applies).
  app.route("/", createWebhookRoutes({ db, stripe, stripeWebhookSecret, serviceFeeRate }));

  // (4) Auth routes — public so unauthenticated browsers can complete OAuth.
  app.route("/", createAuthRoutes({
    db,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    auth0Secret,
    appBaseUrl,
    secureCookies,
    e2eTestMode,
  }));

  // (5) Web gate for the HTML shells. The middleware itself filters to the
  // three exact paths (/, /app, /app/) and lets everything else pass through.
  app.use("*", createWebGateMiddleware({ db, auth0Secret }));

  // (6) API auth: accepts Bearer eqk-… (automation) or a sealed session
  // cookie (browser shells, per §13.5). Without auth0Secret only the
  // Bearer path works — the session-cookie branch degrades to 401.
  const authMiddleware = createAuthMiddleware(db, { auth0Secret });
  app.use("/api/specialists/*", authMiddleware);
  app.use("/api/specialists", authMiddleware);
  app.use("/api/keys/*", authMiddleware);
  app.use("/api/keys", authMiddleware);
  app.use("/api/billing/*", authMiddleware);
  app.use("/api/deposit", authMiddleware);

  // (7) API routes.
  app.route("/", createSpecialistRoutes({ db, internalGate, requireOwner }));
  app.route("/", createKeyRoutes({ db, requireOwner }));
  app.route("/", createBillingRoutes({ db, stripe, internalGate, requireOwner }));
  app.route("/", createDepositRoutes({
    db,
    x402FacilitatorUrl,
    x402ReceiveAddress,
    x402Network,
    x402Asset,
    serviceFeeRate,
  }));

  // (8) Web surfaces (homepage view resolution, discovery, distributions) —
  // mounted last so they decorate only their own routes and never the JSON
  // API (§6). All discovery/catalog/static logic is imported from
  // eloquentsurfaces. The gate above has already redirected unauthenticated
  // requests to /, /app, and /app/, so this mount only serves them when the
  // request is authenticated (or carries a valid Bearer key).
  if (deps.web) mountAccountWeb(app, deps.web);

  return app;
}
