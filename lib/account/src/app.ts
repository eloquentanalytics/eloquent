import { Hono } from "hono";
import type postgres from "postgres";
import type Stripe from "stripe";
import { createAuthMiddleware, createRequireOwner } from "./middleware/auth.js";
import { createInternalGate } from "./middleware/internal-gate.js";
import { createHealthRoutes } from "./routes/health.js";
import { createSpecialistRoutes } from "./routes/specialists.js";
import { createKeyRoutes } from "./routes/keys.js";
import { createBillingRoutes } from "./routes/billing.js";
import { createWebhookRoutes } from "./routes/webhooks.js";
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

  // Health (public, no auth).
  app.route("/", createHealthRoutes(db));

  // Webhooks (Stripe signature, no bearer auth — mounted before the bearer
  // middleware applies).
  app.route("/", createWebhookRoutes({ db, stripe, stripeWebhookSecret, serviceFeeRate }));

  // Bearer auth for everything below.
  const authMiddleware = createAuthMiddleware(db);
  app.use("/api/specialists/*", authMiddleware);
  app.use("/api/specialists", authMiddleware);
  app.use("/api/keys/*", authMiddleware);
  app.use("/api/keys", authMiddleware);
  app.use("/api/billing/*", authMiddleware);

  app.route("/", createSpecialistRoutes({ db, internalGate, requireOwner }));
  app.route("/", createKeyRoutes({ db, requireOwner }));
  app.route("/", createBillingRoutes({ db, stripe, internalGate, requireOwner }));

  // Web surfaces (homepage view resolution, discovery, distributions) — mounted
  // last so they decorate only their own routes and never the JSON API (§6).
  // All discovery/catalog/static logic is imported from eloquentsurfaces.
  if (deps.web) mountAccountWeb(app, deps.web);

  return app;
}
