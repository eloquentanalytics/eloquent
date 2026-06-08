/**
 * Auth0/OIDC routes for the tail service (SPEC §5).
 *
 * Tail self-hosts an Auth0 OIDC client at `tail.eloquentanalytics.com`. There
 * is no cross-service hook from account/agents/polls anymore — the owner logs
 * in directly against tail and the service decides for itself whether to
 * auto-whitelist the caller's IP.
 *
 * Routes mounted at `/`:
 *   GET /api/auth/login    — redirect to Auth0 /authorize
 *   GET /api/auth/callback — exchange code, verify ID token, seal session,
 *                            and if the verified email matches the configured
 *                            TAIL_OWNER_EMAIL, upsert the caller's IP into
 *                            `tail.whitelist` with a 24h expiry
 *   GET /api/auth/logout   — clear session, redirect to Auth0 /v2/logout
 *   GET /api/auth/me       — current session as JSON (401 if absent)
 *
 * Mirrors `lib/account/src/routes/auth.ts` — jose JWKS verification,
 * iron-webcrypto sealed cookie, nanoid OAuth state. Re-implemented here so
 * the tail service is self-contained.
 *
 * CRITICAL: every `c.header("Set-Cookie", ...)` call in this file MUST pass
 * `{ append: true }`. See the comment in lib/tail/src/lib/session.ts.
 */

import { Hono } from "hono";
import type postgres from "postgres";
import { nanoid } from "nanoid";
import { jwtVerify, createRemoteJWKSet, type JWTPayload } from "jose";
import { randomUUID } from "node:crypto";
import type { Logger } from "eloquentsurfaces";
import {
  sealSession,
  setSessionCookie,
  clearSessionCookie,
  getAuthenticatedUser,
  getCookie,
  type SessionData,
} from "../lib/session.js";

export interface AuthRoutesOptions {
  db: postgres.Sql;
  auth0Domain: string;
  auth0ClientId: string;
  auth0ClientSecret: string;
  auth0Secret: string;
  /** Canonical base URL of this deployment. Must match the Auth0 callback URL. */
  appBaseUrl: string;
  /** When true, Set-Cookie carries `; Secure`. False in local dev (no HTTPS). */
  secureCookies?: boolean;
  /**
   * Email address of the platform owner. When a verified ID-token `email`
   * claim equals this value, the callback also upserts the caller's IP into
   * `tail.whitelist` with a 24h expiry. When empty/undefined the
   * auto-whitelist step is skipped for every login.
   */
  ownerEmail?: string;
  /**
   * Shared pino logger. When omitted, a silent no-op is used so this route
   * remains usable in isolated unit tests that don't wire telemetry. The
   * mounted logger is scoped with `.child({ route: "auth" })` so every
   * structured event line is tagged with `route: "auth"` for log filtering.
   */
  logger?: Logger;
}

/**
 * Extract a small, token-free shape from an unknown error. Used to log JWT
 * verification failures without ever risking the raw `id_token`, `access_token`,
 * or full claims sneaking into the log line via `err.toString()` on a custom
 * error subclass that stringifies its payload.
 */
export function sanitizeJwtError(err: unknown): { code: string; message: string } {
  if (err && typeof err === "object") {
    const e = err as { code?: unknown; name?: unknown; message?: unknown };
    const code =
      typeof e.code === "string"
        ? e.code
        : typeof e.name === "string"
          ? e.name
          : "JWTError";
    const message =
      typeof e.message === "string" ? e.message : "JWT verification failed";
    return { code, message };
  }
  return { code: "JWTError", message: "JWT verification failed" };
}

/** Silent stand-in so callers without a logger don't crash. */
function noopLogger(): Logger {
  const noop = () => {};
  const stub = {
    info: noop, warn: noop, error: noop, fatal: noop, debug: noop, trace: noop,
    silent: noop, level: "silent", child: () => stub,
  };
  return stub as unknown as Logger;
}

/**
 * Validate a `returnTo` query value as a safe relative path before issuing a
 * redirect — defeats open-redirect tricks where the param is `//evil.com` or
 * `https://evil.com`.
 */
export function isRelativePath(path: string): boolean {
  if (!path || !path.startsWith("/")) return false;
  if (/^\/[\/\\]/.test(path)) return false;
  try {
    const url = new URL(path, "http://localhost");
    return url.hostname === "localhost";
  } catch {
    return false;
  }
}

/** Extract the caller's IP address from proxy headers. */
function getClientIp(c: {
  req: { header: (name: string) => string | undefined };
}): string {
  return (
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
    c.req.header("x-real-ip") ??
    ""
  );
}

export function createAuthRoutes(opts: AuthRoutesOptions): Hono {
  const {
    db,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    auth0Secret,
    appBaseUrl,
    secureCookies = true,
    ownerEmail,
  } = opts;

  // Scope the structured logger to this route so every emitted line carries
  // `route: "auth"`. Tests inject a recording logger via `opts.logger`.
  const log = (opts.logger ?? noopLogger()).child({ route: "auth" });

  // Build the JWKS once at construction so id-token verification can reuse the
  // jose-internal cache. The remote URL is fixed per tenant.
  const jwks = createRemoteJWKSet(
    new URL(`https://${auth0Domain}/.well-known/jwks.json`),
  );

  const auth = new Hono();
  const secureSuffix = secureCookies ? "; Secure" : "";

  // ---- GET /api/auth/login -------------------------------------------------
  auth.get("/api/auth/login", (c) => {
    const state = nanoid();
    const params = new URLSearchParams({
      response_type: "code",
      client_id: auth0ClientId,
      redirect_uri: `${appBaseUrl}/api/auth/callback`,
      scope: "openid profile email",
      state,
    });

    // Persist a safe `returnTo` so the callback can hop the browser back to
    // the originally requested path.
    const returnTo = c.req.query("returnTo") || "";
    const stashedReturnTo = isRelativePath(returnTo) ? returnTo : "";

    log.info({ return_to: stashedReturnTo }, "auth_login_start");

    const res = c.redirect(`https://${auth0Domain}/authorize?${params}`);

    // CSRF state cookie (10-minute lifetime — plenty for the round trip).
    res.headers.append(
      "Set-Cookie",
      `oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secureSuffix}`,
    );

    if (stashedReturnTo) {
      res.headers.append(
        "Set-Cookie",
        `oauth_return_to=${encodeURIComponent(stashedReturnTo)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secureSuffix}`,
      );
    }

    return res;
  });

  // ---- GET /api/auth/callback ---------------------------------------------
  auth.get("/api/auth/callback", async (c) => {
    // CSRF check against the cookie we set in /login.
    const stateParam = c.req.query("state");
    const stateCookie = getCookie(c, "oauth_state");
    const code = c.req.query("code");

    log.info(
      { code_present: !!code, state_present: !!stateParam },
      "auth_callback_received",
    );

    if (!stateParam || !stateCookie || stateParam !== stateCookie) {
      return c.json({ error: "Invalid OAuth state" }, 403);
    }

    // Clear the state cookie. NOTE on `{ append: true }`: Hono's c.header()
    // replaces by default — without append, the LAST Set-Cookie call in this
    // handler would silently delete the session cookie set below, putting the
    // browser into an infinite redirect loop.
    c.header(
      "Set-Cookie",
      `oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureSuffix}`,
      { append: true },
    );

    if (!code) return c.json({ error: "Missing authorization code" }, 400);

    // Token exchange. redirect_uri must match the /authorize call exactly.
    log.debug({}, "auth_token_exchange_start");
    const tokenRes = await fetch(`https://${auth0Domain}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        client_id: auth0ClientId,
        client_secret: auth0ClientSecret,
        code,
        redirect_uri: `${appBaseUrl}/api/auth/callback`,
      }),
    });
    if (!tokenRes.ok) {
      log.error(
        {
          err: { code: "token_exchange_failed", message: tokenRes.statusText },
          status: tokenRes.status,
        },
        "auth_token_exchange_failed",
      );
      return c.json({ error: "Authentication failed" }, 401);
    }
    log.info({}, "auth_token_exchange_ok");
    const tokens = (await tokenRes.json()) as {
      id_token: string;
      access_token?: string;
    };

    // Verify the ID token against Auth0's JWKS. Issuer / audience pinning
    // makes a stolen token from another tenant or client useless here.
    let payload: JWTPayload & {
      sub?: string;
      email?: string;
      name?: string;
      picture?: string;
    };
    log.debug({}, "auth_jwt_verify_start");
    try {
      const { payload: verified } = await jwtVerify(tokens.id_token, jwks, {
        issuer: `https://${auth0Domain}/`,
        audience: auth0ClientId,
      });
      payload = verified as typeof payload;
    } catch (err) {
      log.error({ err: sanitizeJwtError(err) }, "auth_jwt_verify_failed");
      return c.json({ error: "Invalid ID token" }, 401);
    }

    if (!payload.sub || !payload.email) {
      return c.json({ error: "ID token missing sub/email" }, 401);
    }

    const sessionData: SessionData = {
      auth0UserId: payload.sub,
      ...(payload.email ? { email: payload.email } : {}),
      ...(payload.name ? { name: payload.name } : {}),
      createdAt: Date.now(),
      expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
    };

    const sealed = await sealSession(sessionData, auth0Secret);
    setSessionCookie(c, sealed, { secure: secureCookies });

    // Domain only — never log the full email address.
    const emailDomain = payload.email.includes("@")
      ? payload.email.split("@")[1] ?? ""
      : "";

    // Auto-whitelist hook: if this is the platform owner, upsert their
    // current IP into `tail.whitelist` for 24 hours. Non-owners still get a
    // sealed session but their IP is not whitelisted — the streaming
    // middleware will block them at /api/* until the operator adds them.
    if (ownerEmail && payload.email === ownerEmail) {
      const clientIp = getClientIp(c);
      if (clientIp) {
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
        const label = `owner-auto:${clientIp}`;
        try {
          // Clean up stale auto entries (SPEC §5.2).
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
            {
              email_domain: emailDomain,
              owner_subject: payload.sub,
              ip: clientIp,
            },
            "auth_owner_whitelisted",
          );
        } catch (err) {
          // Best-effort: the session is still sealed; surface the failure but
          // don't break the login (the operator can still whitelist manually).
          log.error(
            { err: sanitizeJwtError(err), ip: clientIp },
            "auth_owner_whitelist_failed",
          );
        }
      } else {
        log.warn(
          { email_domain: emailDomain, owner_subject: payload.sub },
          "auth_owner_whitelist_skipped_no_ip",
        );
      }
      log.info(
        { email_domain: emailDomain, owner_subject: payload.sub },
        "auth_session_created",
      );
    } else {
      // Non-owner login — session sealed, no whitelist write. The whitelist
      // is still the access gate; non-owners won't be able to tail anything
      // until the operator adds them manually.
      log.info(
        { email_domain: emailDomain, owner_subject: payload.sub },
        "auth_session_created_non_owner",
      );
    }

    // Resolve returnTo and clear the cookie.
    const returnToCookie = getCookie(c, "oauth_return_to");
    const returnToPath = returnToCookie ? decodeURIComponent(returnToCookie) : "";
    const redirectPath = isRelativePath(returnToPath) ? returnToPath : "/app/";

    c.header(
      "Set-Cookie",
      `oauth_return_to=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureSuffix}`,
      { append: true },
    );

    return c.redirect(redirectPath);
  });

  // ---- GET /api/auth/logout -----------------------------------------------
  auth.get("/api/auth/logout", async (c) => {
    // Pull the auth0 subject out of the sealed session (if any) before we
    // clear the cookie, so log readers can tie the logout line back to the
    // login line for this session. Best-effort — an expired/invalid cookie
    // means we log `auth0_user_id: null`.
    const user = await getAuthenticatedUser(c, auth0Secret);
    log.info(
      { auth0_user_id: user?.auth0UserId ?? null },
      "auth_logout",
    );
    clearSessionCookie(c, { secure: secureCookies });
    const params = new URLSearchParams({
      client_id: auth0ClientId,
      returnTo: appBaseUrl,
    });
    return c.redirect(`https://${auth0Domain}/v2/logout?${params}`);
  });

  // ---- GET /api/auth/me ---------------------------------------------------
  auth.get("/api/auth/me", async (c) => {
    const user = await getAuthenticatedUser(c, auth0Secret);
    if (!user) return c.json({ error: "Not authenticated" }, 401);
    return c.json({
      auth0UserId: user.auth0UserId,
      ...(user.email ? { email: user.email } : {}),
      ...(user.name ? { name: user.name } : {}),
    });
  });

  return auth;
}
