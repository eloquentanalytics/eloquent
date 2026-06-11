/**
 * App factory for the tail service (SPEC §8).
 *
 * Auth is the shared eloquentsurfaces/auth module (auth.md §8, tail row):
 * the OIDC half comes from createOidcAuth (SPEC §5.2), the whitelist ACL
 * stays local (createTailAuthMiddleware, SPEC §5.1) but builds on the
 * module's hashKey + master-key rule.
 *
 * Mount order:
 *   1. onError
 *   2. Health         — public, no auth
 *   3. OIDC routes    — public OAuth login / callback / me / logout (SPEC §5.2).
 *                       MUST be mounted BEFORE the /api/* auth middleware so
 *                       the auth routes themselves are not gated — a login
 *                       endpoint that requires a session is a chicken-and-egg.
 *   4. Tail auth      — guards /api/* (master key, token hash, IP whitelist)
 *   5. Streaming      — GET /api/tail (WebSocket, SSE, chunked)
 *   6. Whitelist CRUD — /api/whitelist/*, /api/connections/*
 *   7. Web surfaces   — mounted by service.ts after createTailApp returns
 */

import { Hono } from "hono";
import type { Context } from "hono";
import type postgres from "postgres";
import { randomUUID } from "node:crypto";
import { createTailAuthMiddleware } from "./middleware/auth.js";
import { createHealthRoutes } from "./routes/health.js";
import { createWhitelistRoutes } from "./routes/whitelist.js";
import { createTailEndpoint } from "./routes/tail.js";
import type { JournalReader, LogRingBuffer } from "./journal.js";
import { ConnectionTracker } from "./lib/connections.js";
import { createLogger, type Logger } from "eloquentsurfaces";
import { installHonoLogging } from "eloquentsurfaces/hono";
import {
  createOidcAuth,
  type SessionBase,
} from "eloquentsurfaces/auth";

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
  /** Secret used to seal the session cookie (sealSecret for createOidcAuth, >= 32 bytes). */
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
  /** Test seam: routes the OIDC token exchange + JWKS fetches (SPEC §5.2). */
  oidcFetchImpl?: typeof fetch;
}

/** SPEC §5.2 — the tail session cookie. */
export const SESSION_COOKIE_NAME = "eq_tail_session";

/** Extract the caller's IP from proxy headers (x-forwarded-for first). */
function getClientIp(c: Context): string {
  return (
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
    c.req.header("x-real-ip") ??
    ""
  );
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
    secureCookies = true,
    ownerEmail,
    logger,
    oidcFetchImpl,
  } = deps;

  const app = new Hono();
  const connections = new ConnectionTracker(db, maxConnections);
  const log = logger ?? createLogger({ service: "tail" });

  // (0) Logging install — root middleware. Emits one structured http_request
  // line per request via the shared eloquentsurfaces logger (honors inbound
  // X-Request-Id for cross-service correlation) and binds the same logger as
  // the surfaces default-sink so surface_activation events route through it.
  installHonoLogging(app, log);

  // (1) onError
  app.onError((err, c) => {
    const requestId = (c as unknown as { get(k: string): unknown }).get("requestId") as
      | string
      | undefined;
    log.error({ err, request_id: requestId }, "request_error");
    return c.json({ error: "Internal server error" }, 500);
  });

  // (2) Health (public, no auth)
  app.route("/", createHealthRoutes(db, journalReader));

  // (3) OIDC routes — public OAuth surface from eloquentsurfaces/auth
  // (createOidcAuth, SPEC §5.2). Mounted BEFORE the /api/* auth middleware so
  // login/callback/me/logout are reachable without a prior session.
  //
  // onVerifiedIdentity: bare identity passthrough. Tail has no specialist
  // concept (auth module §7) — every verified login produces a SessionBase
  // with specialistId:null. No {redirect}; the whitelist ACL (§5.1) is the
  // access gate, not the login.
  //
  // onSessionCreated: tail's NATIVE owner auto-whitelist upsert (fire-and-
  // forget). When the verified email matches TAIL_OWNER_EMAIL, the caller's
  // IP is upserted into tail.whitelist for 24h. This is tail's in-process
  // write — NOT the surfaces autoWhitelistOwner HTTP hook (which is for
  // services calling tail over the network). A failed upsert never fails
  // the login.
  const oidc = createOidcAuth<SessionBase>({
    cookieName: SESSION_COOKIE_NAME,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    sealSecret: auth0Secret,
    appBaseUrl,
    defaultRedirect: "/app/",
    secureCookies,
    ...(logger ? { logger } : {}),
    ...(oidcFetchImpl ? { fetchImpl: oidcFetchImpl } : {}),

    onVerifiedIdentity: async (claims) => {
      const sub = typeof claims.sub === "string" ? claims.sub : "";
      const email =
        typeof claims["email"] === "string" ? (claims["email"] as string) : "";
      return {
        specialistId: null,
        auth0UserId: sub,
        email,
        ...(typeof claims["name"] === "string"
          ? { name: claims["name"] as string }
          : {}),
        ...(typeof claims["picture"] === "string"
          ? { picture: claims["picture"] as string }
          : {}),
      };
    },

    onSessionCreated: async (session, _claims, { c }) => {
      if (!ownerEmail || session.email !== ownerEmail) {
        log.info(
          { owner_subject: session.auth0UserId },
          "auth_session_created_non_owner",
        );
        return;
      }
      const clientIp = getClientIp(c);
      if (!clientIp) {
        log.warn(
          { owner_subject: session.auth0UserId },
          "auth_owner_whitelist_skipped_no_ip",
        );
        return;
      }
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const label = `owner-auto:${clientIp}`;
      try {
        // Sweep stale auto entries (SPEC §5.2).
        await db`
          DELETE FROM tail.whitelist
          WHERE is_auto = true AND expires_at < now()
        `.catch(() => {});

        await db`
          INSERT INTO tail.whitelist
            (id, label, auth_type, ip_address, scopes, is_active, is_auto, expires_at)
          VALUES (
            ${randomUUID()},
            ${label},
            'ip',
            ${clientIp},
            '{"services":"*","level":"debug"}',
            true,
            true,
            ${expiresAt.toISOString()}
          )
          ON CONFLICT (ip_address) DO UPDATE
          SET expires_at = ${expiresAt.toISOString()},
              is_active = true,
              updated_at = now(),
              label = ${label}
        `;
        log.info(
          { owner_subject: session.auth0UserId, ip: clientIp },
          "auth_owner_whitelisted",
        );
      } catch (err) {
        // Best-effort: the session is sealed regardless; surface the failure
        // but never break the login (operator can whitelist manually).
        log.error(
          { err: { message: (err as Error)?.message }, ip: clientIp },
          "auth_owner_whitelist_failed",
        );
      }
    },
  });
  app.route("/", oidc.routes);

  // (4) Tail auth middleware — guards /api/*. The /api/auth/* routes mounted
  // above are already attached, so this middleware effectively gates the
  // streaming + whitelist CRUD endpoints below. Also passed into the
  // streaming sub-app: @hono/node-ws dispatches WebSocket upgrades through
  // its own Hono instance (the sub-app), and parent-level middleware does
  // NOT run on that path — the WS handler would see tailAuth as undefined
  // and crash on `auth.scopes` access.
  const tailAuth = createTailAuthMiddleware(db, eloquentApiKey);
  app.use("/api/*", tailAuth);

  // (5) Streaming endpoint
  const { app: tailRoutes, injectWebSocket } = createTailEndpoint({
    db,
    connections,
    ringBuffer,
    keepaliveMs,
    maxConnections,
    auth: tailAuth,
  });
  app.route("/", tailRoutes);

  // (6) Whitelist CRUD + connections management
  app.route("/", createWhitelistRoutes({ db, connections, ownerSubject }));

  // (7) Web surfaces mounted by service.ts

  // Mark nodeEnv as referenced (kept on AppDeps for future hooks).
  void nodeEnv;

  return { app, connections, injectWebSocket };
}
