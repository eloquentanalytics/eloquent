/**
 * App factory for the tail service (SPEC §8).
 *
 * Mount order:
 *   1. onError
 *   2. Health         — public, no auth
 *   3. Auth routes    — public OAuth login / callback / me / logout (SPEC §5).
 *                       MUST be mounted BEFORE the /api/* auth middleware so
 *                       the auth routes themselves are not gated — a login
 *                       endpoint that requires a session is a chicken-and-egg.
 *   4. Tail auth      — guards /api/* (master key, token hash, IP whitelist)
 *   5. Streaming      — GET /api/tail (WebSocket, SSE, chunked)
 *   6. Whitelist CRUD — /api/whitelist/*, /api/connections/*
 *   7. Web surfaces   — mounted by service.ts after createTailApp returns
 */

import { Hono } from "hono";
import type postgres from "postgres";
import { createTailAuthMiddleware } from "./middleware/auth.js";
import { createHealthRoutes } from "./routes/health.js";
import { createWhitelistRoutes } from "./routes/whitelist.js";
import { createTailEndpoint } from "./routes/tail.js";
import { createAuthRoutes } from "./routes/auth.js";
import type { JournalReader, LogRingBuffer } from "./journal.js";
import { ConnectionTracker } from "./lib/connections.js";
import type { Logger } from "eloquentsurfaces";

export interface AppDeps {
  db: postgres.Sql;
  eloquentApiKey: string;
  appBaseUrl: string;
  nodeEnv: string;
  journalReader: JournalReader | null;
  ringBuffer: LogRingBuffer;
  keepaliveMs: number;
  maxConnections: number;
  ownerSubject?: string;
  /** Auth0 tenant domain (e.g. `eloquent.us.auth0.com`). */
  auth0Domain: string;
  /** Auth0 application client id for the tail service. */
  auth0ClientId: string;
  /** Auth0 application client secret for the tail service. */
  auth0ClientSecret: string;
  /** Secret used to seal the session cookie (iron-webcrypto, >= 32 bytes). */
  auth0Secret: string;
  /** When true, Set-Cookie includes `; Secure`. Defaults to true. */
  secureCookies?: boolean;
  /**
   * Email address of the platform owner. When set, a successful Auth0
   * callback with a matching `email` claim upserts the caller's IP into
   * `tail.whitelist` for 24 hours (SPEC §5.2).
   */
  ownerEmail?: string;
  /** Optional shared pino logger; defaults to a silent no-op. */
  logger?: Logger;
}

export function createTailApp(deps: AppDeps) {
  const {
    db,
    eloquentApiKey,
    nodeEnv,
    journalReader,
    ringBuffer,
    keepaliveMs,
    maxConnections,
    ownerSubject,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    auth0Secret,
    appBaseUrl,
    secureCookies,
    ownerEmail,
    logger,
  } = deps;

  const app = new Hono();
  const connections = new ConnectionTracker(db, maxConnections);

  // (1) onError
  app.onError((err, c) => {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: "error",
        service: "tail",
        error: err.message,
        stack: err.stack,
      }),
    );
    return c.json({ error: "Internal server error" }, 500);
  });

  // (2) Health (public, no auth)
  app.route("/", createHealthRoutes(db, journalReader));

  // (3) Auth routes — public OAuth surface. Mounted BEFORE the /api/* auth
  // middleware so login/callback/me/logout are reachable without a prior
  // session. The auto-whitelist write happens inside the callback handler.
  app.route(
    "/",
    createAuthRoutes({
      db,
      auth0Domain,
      auth0ClientId,
      auth0ClientSecret,
      auth0Secret,
      appBaseUrl,
      ...(secureCookies !== undefined ? { secureCookies } : {}),
      ...(ownerEmail ? { ownerEmail } : {}),
      ...(logger ? { logger } : {}),
    }),
  );

  // (4) Tail auth middleware — guards /api/*. The /api/auth/* routes mounted
  // above are already attached, so this middleware effectively gates the
  // streaming + whitelist CRUD endpoints below.
  app.use("/api/*", createTailAuthMiddleware(db, eloquentApiKey));

  // (5) Streaming endpoint
  const { app: tailRoutes, injectWebSocket } = createTailEndpoint({
    db,
    connections,
    ringBuffer,
    keepaliveMs,
    maxConnections,
  });
  app.route("/", tailRoutes);

  // (6) Whitelist CRUD + connections management
  app.route("/", createWhitelistRoutes({ db, connections, ownerSubject }));

  // (7) Web surfaces mounted by service.ts

  // Mark nodeEnv as referenced (kept on AppDeps for future hooks).
  void nodeEnv;

  return { app, connections, injectWebSocket };
}
