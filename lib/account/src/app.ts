import { Hono } from "hono";
import type postgres from "postgres";
import type Stripe from "stripe";
import { createAuthMiddleware } from "./middleware/auth.js";
import { createHealthRoutes } from "./routes/health.js";
import { createSpecialistRoutes } from "./routes/specialists.js";
import { createKeyRoutes } from "./routes/keys.js";
import { createBillingRoutes } from "./routes/billing.js";
import { createWebhookRoutes } from "./routes/webhooks.js";

export interface AppDeps {
  db: postgres.Sql;
  stripe: Stripe;
  stripePriceId: string;
  stripeMeterId: string;
  stripeWebhookSecret: string;
  serviceFeeRate: number;
}

export function createAccountApp(deps: AppDeps): Hono {
  const { db, stripe, stripePriceId, stripeMeterId, stripeWebhookSecret, serviceFeeRate } = deps;

  const app = new Hono();

  // Global error handler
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

  // Health (public, no auth)
  app.route("/", createHealthRoutes(db));

  // Webhooks (Stripe signature, no Bearer auth)
  app.route("/", createWebhookRoutes({ db, stripe, stripeWebhookSecret, serviceFeeRate }));

  // Auth middleware for all /api/* routes (except webhooks which are mounted above)
  const authMiddleware = createAuthMiddleware(db);
  app.use("/api/specialists/*", authMiddleware);
  app.use("/api/keys/*", authMiddleware);
  app.use("/api/keys", authMiddleware);
  app.use("/api/billing/*", authMiddleware);

  // Authenticated routes
  app.route("/", createSpecialistRoutes({ db, stripe, stripePriceId }));
  app.route("/", createKeyRoutes(db));
  app.route("/", createBillingRoutes({ db, stripe, stripePriceId, stripeMeterId }));

  return app;
}
