/**
 * App factory for the models service (SPEC §9).
 *
 * Takes AppDeps, returns a fully-configured Hono app.
 * Mount order:
 *   1. onError
 *   2. Health         — public
 *   3. Auth routes    — public OAuth login / callback / me / logout
 *   4. Web gate       — guards /, /app, /app/ only (HTML shells)
 *   5. API bearer     — guards /api/*
 *   6. Model routes
 *   7. Preset routes
 *   8. Worker routes
 *   9. Web surfaces   — mounted by service.ts after createModelsApp returns
 */

import { Hono } from "hono";
import type postgres from "postgres";
import type { AccountClient } from "./lib/account-client.js";
import { createAuthMiddleware } from "./middleware/auth.js";
import { createWebGateMiddleware } from "./middleware/web-gate.js";
import { createHealthRoutes } from "./routes/health.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createModelRoutes } from "./routes/models.js";
import { createPresetRoutes } from "./routes/presets.js";
import { createWorkerRoutes } from "./routes/workers.js";

export interface AppDeps {
  db: postgres.Sql;
  accountClient: AccountClient;
  accountApiKey: string;
  accountBaseUrl: string;
  appBaseUrl: string;
  nodeEnv: string;
  eloquentApiKey?: string;
  auth0Domain: string;
  auth0ClientId: string;
  auth0ClientSecret: string;
  auth0Secret: string;
  secureCookies?: boolean;
}

export function createModelsApp(deps: AppDeps): Hono {
  const {
    db,
    accountClient,
    accountApiKey,
    accountBaseUrl,
    appBaseUrl,
    nodeEnv,
    eloquentApiKey = "",
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    auth0Secret,
    secureCookies = true,
  } = deps;

  const app = new Hono();

  // (1) onError
  app.onError((err, c) => {
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: "error",
      service: "models",
      error: err.message,
      stack: err.stack,
    }));
    return c.json({ error: "Internal server error" }, 500);
  });

  // (2) Health (public, no auth)
  app.route("/", createHealthRoutes(db));

  // (3) Auth routes — public so unauthenticated browsers can complete OAuth.
  app.route("/", createAuthRoutes({
    db,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    auth0Secret,
    appBaseUrl,
    accountBaseUrl,
    secureCookies,
  }));

  // (4) Web gate for the HTML shells.
  app.use("*", createWebGateMiddleware({ db, auth0Secret }));

  // (5) API bearer middleware — guards /api/* routes.
  const authMiddleware = createAuthMiddleware(db, eloquentApiKey);
  app.use("/api/*", authMiddleware);

  // (6) Model routes
  app.route("/", createModelRoutes({ db }));

  // (7) Preset routes
  app.route("/", createPresetRoutes({ db }));

  // (8) Worker routes
  app.route("/", createWorkerRoutes({ db, accountClient, accountApiKey }));

  // (9) Web surfaces are mounted by the service module (service.ts)

  return app;
}
