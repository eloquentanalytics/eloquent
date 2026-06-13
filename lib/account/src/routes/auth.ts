/**
 * Auth0/OIDC routes for the account service (SPEC §13.5).
 *
 * Routes mounted at `/`:
 *   GET /api/auth/login    — redirect to Auth0 /authorize
 *   GET /api/auth/callback — exchange code, verify ID token, seal session
 *   GET /api/auth/logout   — clear session, redirect to Auth0 /v2/logout
 *   GET /api/auth/me       — current session as JSON (401 if absent)
 *
 * Reuses the same shape as `lib/polls/src/routes/auth.ts` (jose JWKS,
 * iron-webcrypto session, nanoid state). Re-implemented here so the
 * account service is self-contained — there is no cross-package import
 * of polls auth code (only `eloquentsurfaces` is shared).
 *
 * CRITICAL: every `c.header("Set-Cookie", ...)` call in this file MUST pass
 * `{ append: true }`. See the comment in lib/account/src/lib/session.ts.
 */

import { Hono } from "hono";
import type postgres from "postgres";
import { nanoid } from "nanoid";
import { jwtVerify, createRemoteJWKSet, type JWTPayload } from "jose";
import type { Logger } from "eloquentsurfaces";
import {
  sealSession,
  setSessionCookie,
  clearSessionCookie,
  getAuthenticatedUser,
  getCookie,
  type SessionData,
} from "../lib/session.js";
import { upsertSpecialist } from "../lib/specialists.js";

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
   * When true, mount `GET /dev-login` and `POST /api/auth/test-login` — both
   * bypass Auth0 and synthesize a sealed session cookie for a fake specialist.
   * Gated on the `E2E_TEST_MODE=true` env so the endpoints can never be
   * reached in a production deployment. When false (the default), both routes
   * return 403. See lib/polls/src/routes/auth.ts for the parallel pattern.
   */
  e2eTestMode?: boolean;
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
 * `https://evil.com`. Copied verbatim from polls's auth.ts.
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

export function createAuthRoutes(opts: AuthRoutesOptions): Hono {
  const {
    db,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    auth0Secret,
    appBaseUrl,
    secureCookies = true,
    e2eTestMode = false,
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
    // the originally requested path. We compute it here (before redirecting)
    // so we can log whether one was stashed.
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
    // browser into an infinite redirect loop. See lib/polls/src/lib/auth.ts.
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
      // We deliberately do NOT log the response body — Auth0 surfaces error
      // payloads here that have, historically, echoed the submitted code back
      // and could contain other sensitive material on a misconfigured tenant.
      // Status + a sanitized error string is enough to triage from journald.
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
      // sanitizeJwtError keeps tokens and claims out of the log line even if
      // jose hands us an error whose stringification leaks payload bytes.
      log.error({ err: sanitizeJwtError(err) }, "auth_jwt_verify_failed");
      return c.json({ error: "Invalid ID token" }, 401);
    }

    if (!payload.sub || !payload.email) {
      return c.json({ error: "ID token missing sub/email" }, 401);
    }

    // In-process upsert — the account service IS the specialists store, so we
    // call the lib directly. No HTTP round trip to /api/specialists.
    const { specialist } = await upsertSpecialist(db, {
      auth0UserId: payload.sub,
      email: payload.email,
    });

    // Domain only — never log the full email address. The split fallback
    // covers degenerate inputs that lack `@` (the gate above already rejects
    // missing email, but be defensive in case of upstream changes).
    const emailDomain = payload.email.includes("@")
      ? payload.email.split("@")[1] ?? ""
      : "";
    log.info(
      { specialist_id: specialist.id, email_domain: emailDomain },
      "auth_session_created",
    );

    const sessionData: SessionData = {
      specialistId: specialist.id,
      auth0UserId: payload.sub,
      email: payload.email,
      ...(payload.name ? { name: payload.name } : {}),
      ...(payload.picture ? { picture: payload.picture } : {}),
    };

    const sealed = await sealSession(sessionData, auth0Secret);
    setSessionCookie(c, sealed, { secure: secureCookies });

    // Resolve returnTo and clear the cookie. Both Set-Cookie writes use
    // `{ append: true }` (the helper already does, here we do it inline).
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
    // Pull the specialist id out of the sealed session (if any) before we
    // clear the cookie, so log readers can tie the logout line back to the
    // login line for this session. Best-effort — an expired/invalid cookie
    // means we log `specialist_id: null`.
    const user = await getAuthenticatedUser(c, auth0Secret, secureCookies);
    log.info(
      { specialist_id: user?.specialistId ?? null },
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
    const user = await getAuthenticatedUser(c, auth0Secret, secureCookies);
    if (!user) return c.json({ error: "Not authenticated" }, 401);
    return c.json({
      specialistId: user.specialistId,
      email: user.email,
      ...(user.name ? { name: user.name } : {}),
      ...(user.picture ? { picture: user.picture } : {}),
    });
  });

  // ---- GET /dev-login -----------------------------------------------------
  //
  // Test-only browser shortcut. Synthesizes a sealed session cookie for a
  // fake specialist (upserted via upsertSpecialist) and 302s to /app/. Gated
  // on the `e2eTestMode` constructor flag — without the env, returns 403.
  //
  // Parallels lib/polls/src/routes/auth.ts: GET /dev-login. The polls version
  // uses a plaintext JSON cookie; here we go through the same sealSession
  // helper the real /api/auth/callback uses so the session is byte-identical
  // to a production session (the gate code does not need a test branch).
  auth.get("/dev-login", async (c) => {
    if (!e2eTestMode) {
      return c.json({ error: "Test mode not enabled" }, 403);
    }
    const email = c.req.query("email") || "e2e@localhost.test";
    const auth0UserId = c.req.query("auth0_user_id") || "auth0|e2e-dev";

    const { specialist } = await upsertSpecialist(db, {
      auth0UserId,
      email,
    });

    const sessionData: SessionData = {
      specialistId: specialist.id,
      auth0UserId,
      email,
    };
    const sealed = await sealSession(sessionData, auth0Secret);
    setSessionCookie(c, sealed, { secure: secureCookies });
    return c.redirect("/app/");
  });

  // ---- POST /api/auth/test-login ------------------------------------------
  //
  // JSON variant of /dev-login for headless Playwright runs that prefer to
  // pre-seed a session via APIRequestContext rather than a browser navigation.
  // Body shape mirrors the polls test-login (`{user_id, email}`) but accepts
  // the more explicit `{auth0_user_id, email}` form too. Returns the new
  // specialist id so a caller can pin it in a subsequent API call.
  auth.post("/api/auth/test-login", async (c) => {
    if (!e2eTestMode) {
      return c.json({ error: "Test mode not enabled" }, 403);
    }
    let body: { email?: string; auth0_user_id?: string; user_id?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    const email = body.email;
    const auth0UserId = body.auth0_user_id || body.user_id;
    if (!email || !auth0UserId) {
      return c.json({ error: "Missing email or auth0_user_id" }, 400);
    }

    const { specialist } = await upsertSpecialist(db, {
      auth0UserId,
      email,
    });

    const sessionData: SessionData = {
      specialistId: specialist.id,
      auth0UserId,
      email,
    };
    const sealed = await sealSession(sessionData, auth0Secret);
    setSessionCookie(c, sealed, { secure: secureCookies });
    return c.json({ ok: true, specialistId: specialist.id });
  });

  return auth;
}
