/**
 * App factory for the agents service (SPEC §7).
 *
 * Takes AppDeps, returns a fully-configured Hono app.
 * Mount order:
 *   1. onError
 *   2. Health         — public
 *   3. Auth routes    — public OAuth login / callback / me / logout
 *   4. Web gate       — guards /, /app, /app/ only (HTML shells)
 *   5. API bearer     — guards /api/*
 *   6. Agent routes
 *   7. Run routes
 *   8. Web surfaces   — mounted by service.ts after createAgentsApp returns
 */

import { Hono } from "hono";
import type postgres from "postgres";
import type { AccountClient } from "./lib/account-client.js";
import type { SandboxExecutor } from "./lib/sandbox.js";
import { createAuthMiddleware } from "./middleware/auth.js";
import { createWebGateMiddleware } from "./middleware/web-gate.js";
import { createHealthRoutes } from "./routes/health.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createAgentRoutes } from "./routes/agents.js";
import { createRunRoutes } from "./routes/runs.js";

export interface AppDeps {
  db: postgres.Sql;
  accountClient: AccountClient;
  sandbox: SandboxExecutor;
  accountApiKey: string;
  accountBaseUrl: string;
  appBaseUrl: string;
  nodeEnv: string;
  eloquentApiKey?: string;
  /** Auth0 tenant domain (e.g. `eloquent.us.auth0.com`). */
  auth0Domain: string;
  /** Auth0 application client id. */
  auth0ClientId: string;
  /** Auth0 application client secret. */
  auth0ClientSecret: string;
  /** Secret used to seal the session cookie (iron-webcrypto). */
  auth0Secret: string;
  /** When true, Set-Cookie includes `; Secure`. Defaults to true. */
  secureCookies?: boolean;
}

export function createAgentsApp(deps: AppDeps): Hono {
  const {
    db,
    accountClient,
    sandbox,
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
      service: "agents",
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

  // (4) Web gate for the HTML shells. The middleware itself filters to the
  // three exact paths (/, /app, /app/) and lets everything else pass through.
  app.use("*", createWebGateMiddleware({ db, auth0Secret }));

  // (5) API bearer middleware — guards /api/* routes.
  const authMiddleware = createAuthMiddleware(db, eloquentApiKey);
  app.use("/api/*", authMiddleware);

  // (6) Agent routes
  app.route("/", createAgentRoutes({ db, accountClient, accountApiKey }));

  // (7) Run routes
  app.route("/", createRunRoutes({ db, accountClient, sandbox, accountApiKey, nodeEnv }));

  // (8) Web surfaces are mounted by the service module (service.ts)

  return app;
}
