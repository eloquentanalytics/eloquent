/**
 * App factory for the agents service (SPEC §7).
 *
 * Auth is the shared eloquentsurfaces/auth module (SPEC §4 /
 * lib/surfaces/spec/auth.md) — one KeyValidator instance shared by the
 * API middleware and the web gate, OIDC routes from createOidcAuth with
 * the agents SELECT-or-redirect identity rule, and last_used_at
 * delegated through accountClient.touchLastUsed.
 *
 * Mount order:
 *   1. onError
 *   2. Health         — public
 *   3. OIDC routes    — public OAuth login / callback / me / logout
 *   4. Web gate       — guards /, /app, /app/ only (HTML shells)
 *   5. API bearer     — guards /api/*
 *   6. Agent routes
 *   7. Run routes
 *   8. Web surfaces   — mounted by service.ts after createAgentsApp returns
 */

import { Hono } from "hono";
import type postgres from "postgres";
import {
  createKeyValidator,
  createAuthMiddleware,
  createOidcAuth,
  createWebGate,
  type AccountClient,
  type Sql,
  type SessionBase,
} from "eloquentsurfaces/auth";
import { autoWhitelistOwner, createLogger } from "eloquentsurfaces";
import { installHonoLogging } from "eloquentsurfaces/hono";
import type { Logger } from "eloquentsurfaces/logger";
import type { SandboxExecutor } from "./lib/sandbox.js";
import { MutexSet } from "./lib/scheduler.js";
import { createHealthRoutes } from "./routes/health.js";
import { createAgentRoutes } from "./routes/agents.js";
import { createRunRoutes } from "./routes/runs.js";

/** SPEC §4.4 — the agents session cookie. */
export const SESSION_COOKIE_NAME = "eq_agents_session";

export interface AppDeps {
  db: postgres.Sql;
  /** The shared eloquentsurfaces/auth AccountClient (SPEC §4.5). */
  accountClient: AccountClient;
  sandbox: SandboxExecutor;
  /**
   * The shared at-most-once mutex (SPEC §6.3 / §6.4). The same instance is
   * passed to startScheduler so the cron loop and the manual trigger
   * coordinate on one set of per-definition locks. When omitted, the run
   * routes create a private mutex (test / library convenience).
   */
  mutex?: MutexSet;
  /**
   * Test seam (SPEC §6.4): invoked after a manual run's fire-and-forget
   * background task finishes its terminal transition, settle, and mutex
   * release. Production leaves this undefined.
   */
  onRunSettled?: () => void;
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
  /** Structured service logger (auth paths never console.*, SPEC §4.9 change 8). */
  logger?: Logger;
  /** Test seam: routes the OIDC token exchange + JWKS fetches. */
  oidcFetchImpl?: typeof fetch;
}

export function createAgentsApp(deps: AppDeps): Hono {
  const {
    db,
    accountClient,
    sandbox,
    mutex = new MutexSet(),
    onRunSettled,
    accountBaseUrl,
    appBaseUrl,
    eloquentApiKey = "",
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    auth0Secret,
    secureCookies = true,
    logger,
    oidcFetchImpl,
  } = deps;

  const app = new Hono();
  const log = logger ?? createLogger({ service: "agents" });

  // Surfaces plumbing: pino → stdout → journald, plus per-request
  // http_request log lines and X-Request-Id propagation. Mount before
  // any routes so every request is observed.
  installHonoLogging(app, log);

  // (1) onError
  app.onError((err, c) => {
    const requestId = (c as unknown as { get(k: string): unknown }).get("requestId");
    if (logger) {
      logger.error({ err: { name: err.name, message: err.message }, request_id: requestId }, "unhandled_error");
    } else {
      console.error(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: "error",
        service: "agents",
        error: err.message,
        stack: err.stack,
        request_id: requestId,
      }));
    }
    return c.json({ error: "Internal server error" }, 500);
  });

  // (2) Health (public, no auth)
  app.route("/", createHealthRoutes(db));

  // Shared key validator (SPEC §4.1) — one instance for the API
  // middleware and the web gate, so master/service-key acceptance is
  // identical at both. last_used_at is delegated via touchLastUsed.
  const validator = createKeyValidator({
    db: db as unknown as Sql,
    schema: "account",
    masterKey: eloquentApiKey || undefined,
    onValidKey: (keyHash) => accountClient.touchLastUsed(keyHash),
  });

  // (3) OIDC routes (SPEC §4.4) — public so browsers can complete OAuth.
  const oidc = createOidcAuth<SessionBase>({
    cookieName: SESSION_COOKIE_NAME,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    sealSecret: auth0Secret,
    appBaseUrl,
    defaultRedirect: "/app/",
    secureCookies,
    logger,
    ...(oidcFetchImpl ? { fetchImpl: oidcFetchImpl } : {}),

    // SELECT-or-redirect identity rule (SPEC §4.4): owner rows only,
    // disabled excluded; miss → account's login. Agents never provisions
    // specialists at login (SELECT-only on account.specialists).
    onVerifiedIdentity: async (claims) => {
      const sub = typeof claims.sub === "string" ? claims.sub : "";
      const email = typeof claims["email"] === "string" ? (claims["email"] as string) : "";
      if (!sub) return { redirect: `${accountBaseUrl}/api/auth/login` };

      const rows = await db`
        SELECT id, email
        FROM account.specialists
        WHERE auth0_user_id = ${sub}
          AND owner_id IS NULL
          AND disabled_at IS NULL
        LIMIT 1
      `;
      if (rows.length === 0) {
        return { redirect: `${accountBaseUrl}/api/auth/login` };
      }
      const specialist = rows[0] as { id: string; email: string | null };

      return {
        specialistId: specialist.id,
        auth0UserId: sub,
        email: email || (specialist.email ?? ""),
        ...(typeof claims["name"] === "string" ? { name: claims["name"] as string } : {}),
        ...(typeof claims["picture"] === "string" ? { picture: claims["picture"] as string } : {}),
      };
    },

    // Tail auto-whitelist (fire-and-forget; failure never fails login).
    // Surfaces reads TAIL_API_KEY / TAIL_BASE_URL from process.env.
    onSessionCreated: async (session, _claims, { c }) => {
      const clientIp =
        c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
        c.req.header("x-real-ip") ??
        "";
      if (clientIp) {
        autoWhitelistOwner({}, session.auth0UserId, clientIp, session.email);
      }
    },
  });
  app.route("/", oidc.routes);

  // (4) Web gate for the HTML shells (SPEC §4.6) — shares the validator.
  app.use(
    "*",
    createWebGate({
      validator,
      sessionSecret: auth0Secret,
      cookieName: SESSION_COOKIE_NAME,
    }),
  );

  // (5) API bearer middleware (SPEC §4.2) — guards /api/* routes.
  app.use("/api/*", createAuthMiddleware(validator));

  // (6) Agent routes
  app.route("/", createAgentRoutes({ db, accountClient }));

  // (7) Run routes — share the at-most-once mutex with the scheduler.
  app.route(
    "/",
    createRunRoutes({
      db,
      accountClient,
      sandbox,
      mutex,
      nodeEnv: deps.nodeEnv,
      ...(onRunSettled ? { onRunSettled } : {}),
    }),
  );

  // (8) Web surfaces are mounted by the service module (service.ts)

  return app;
}
