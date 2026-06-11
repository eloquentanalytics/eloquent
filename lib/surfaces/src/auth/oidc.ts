/**
 * §4 OIDC login + sealed sessions.
 *
 * The dance is identical across all five copies today and preserved here: a
 * nanoid state cookie, a JSON token exchange, ID-token verification against
 * the remote JWKS (no /userinfo), then an injectable identity hook before
 * sealing the session. No nonce, no PKCE (status quo — added once here if at
 * all).
 *
 * CRITICAL: every Set-Cookie uses append semantics (see session.ts).
 */

import { Hono } from "hono";
import type { Context } from "hono";
import { nanoid } from "nanoid";
import {
  jwtVerify,
  createRemoteJWKSet,
  customFetch,
  type JWTPayload,
} from "jose";
import type { Logger } from "../logger.js";
import {
  sealSession,
  unsealSession,
  setSessionCookie,
  clearCookie,
  getCookie,
  type SessionBase,
} from "./session.js";

export type { SessionBase };

export interface OidcAuthOptions<TSession extends SessionBase> {
  /** "eq_<svc>_session". */
  cookieName: string;
  auth0Domain: string;
  auth0ClientId: string;
  auth0ClientSecret: string;
  /** AUTH0_SECRET (shared tenant key). */
  sealSecret: string;
  appBaseUrl: string;
  /** polls: resolveOrigin(req.url) vs allowedOrigins. */
  resolveBaseUrl?: (c: Context) => string;
  /** "/app/" (polls: "/dashboard"). */
  defaultRedirect?: string;
  secureCookies: boolean;
  /** mounts /dev-login + /api/auth/test-login when true. */
  e2eTestMode?: boolean;
  /** surfaces createLogger; never console.*. */
  logger?: Logger;
  /** inject a custom fetch (token exchange + JWKS) — used in tests. */
  fetchImpl?: typeof fetch;
  onVerifiedIdentity: (
    claims: JWTPayload,
    ctx: { c: Context },
  ) => Promise<TSession | { redirect: string }>;
  /** fire-and-forget side effect after a session is created. */
  onSessionCreated?: (
    session: TSession,
    claims: JWTPayload,
    ctx: { c: Context },
  ) => Promise<void>;
}

export interface OidcAuth<TSession extends SessionBase> {
  routes: Hono;
  getSession(c: Context): Promise<TSession | null>;
  sealSession(session: TSession): Promise<string>;
  unsealSession(cookie: string): Promise<TSession | null>;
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

/** A safe relative path? Defeats open-redirect via `//evil.com` / absolute. */
export function isRelativePath(path: string): boolean {
  if (!path || !path.startsWith("/")) return false;
  if (/^\/[/\\]/.test(path)) return false;
  try {
    const url = new URL(path, "http://localhost");
    return url.hostname === "localhost";
  } catch {
    return false;
  }
}

export function createOidcAuth<TSession extends SessionBase>(
  opts: OidcAuthOptions<TSession>,
): OidcAuth<TSession> {
  const {
    cookieName,
    auth0Domain,
    auth0ClientId,
    auth0ClientSecret,
    sealSecret,
    appBaseUrl,
    secureCookies,
    e2eTestMode = false,
    onVerifiedIdentity,
    onSessionCreated,
  } = opts;
  const defaultRedirect = opts.defaultRedirect ?? "/app/";
  const fetchImpl = opts.fetchImpl ?? fetch;
  const log = (opts.logger ?? noopLogger()).child({ route: "auth" });
  const secureSuffix = secureCookies ? "; Secure" : "";

  // One remote JWKS per factory. customFetch routes the JWKS fetch through the
  // injected fetch so tests can serve a local key set.
  const jwks = createRemoteJWKSet(
    new URL(`https://${auth0Domain}/.well-known/jwks.json`),
    { [customFetch]: fetchImpl },
  );

  const resolveBaseUrl = opts.resolveBaseUrl ?? (() => appBaseUrl);

  async function sealTSession(session: TSession): Promise<string> {
    return sealSession(session, sealSecret);
  }
  async function unsealTSession(cookie: string): Promise<TSession | null> {
    return unsealSession<TSession>(cookie, sealSecret);
  }

  async function getSession(c: Context): Promise<TSession | null> {
    const cookie = getCookie(c, cookieName);
    if (!cookie) return null;
    return unsealTSession(cookie);
  }

  const routes = new Hono();

  // ---- GET /api/auth/login ------------------------------------------------
  routes.get("/api/auth/login", (c) => {
    const state = nanoid();
    const params = new URLSearchParams({
      response_type: "code",
      client_id: auth0ClientId,
      redirect_uri: `${appBaseUrl}/api/auth/callback`,
      scope: "openid profile email",
      state,
    });

    const returnTo = c.req.query("returnTo") || "";
    const stashedReturnTo = isRelativePath(returnTo) ? returnTo : "";

    log.info({ return_to: stashedReturnTo }, "auth_login_start");

    c.header(
      "Set-Cookie",
      `oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secureSuffix}`,
      { append: true },
    );
    if (stashedReturnTo) {
      c.header(
        "Set-Cookie",
        `oauth_return_to=${encodeURIComponent(stashedReturnTo)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secureSuffix}`,
        { append: true },
      );
    }

    return c.redirect(`https://${auth0Domain}/authorize?${params}`);
  });

  // ---- GET /api/auth/callback ---------------------------------------------
  routes.get("/api/auth/callback", async (c) => {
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

    // Clear state cookie (append — must not clobber the session cookie below).
    clearCookie(c, "oauth_state", { secure: secureCookies });

    if (!code) return c.json({ error: "Missing authorization code" }, 400);

    // Token exchange (JSON, grant_type authorization_code).
    const tokenRes = await fetchImpl(`https://${auth0Domain}/oauth/token`, {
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
        { err: { code: "token_exchange_failed", message: tokenRes.statusText }, status: tokenRes.status },
        "auth_token_exchange_failed",
      );
      return c.json({ error: "Authentication failed" }, 401);
    }
    const tokens = (await tokenRes.json()) as { id_token: string; access_token?: string };

    // Verify the ID token against the remote JWKS. Claims read from the ID
    // token only (no /userinfo call).
    let claims: JWTPayload;
    try {
      const { payload } = await jwtVerify(tokens.id_token, jwks, {
        issuer: `https://${auth0Domain}/`,
        audience: auth0ClientId,
      });
      claims = payload;
    } catch (err) {
      log.error({ err: sanitizeJwtError(err) }, "auth_jwt_verify_failed");
      return c.json({ error: "Invalid ID token" }, 401);
    }

    const verified = await onVerifiedIdentity(claims, { c });

    // A {redirect} short-circuit 302s without a session (e.g. agents/models'
    // unknown-user → account login).
    if (verified && typeof verified === "object" && "redirect" in verified) {
      return c.redirect(verified.redirect);
    }

    const session = verified as TSession;
    const sealed = await sealTSession(session);
    setSessionCookie(c, cookieName, sealed, { secure: secureCookies });

    // Fire onSessionCreated — failures must NOT fail the callback.
    if (onSessionCreated) {
      void Promise.resolve()
        .then(() => onSessionCreated(session, claims, { c }))
        .catch((err) => log.debug({ err: sanitizeJwtError(err) }, "auth_on_session_created_failed"));
    }

    // Resolve returnTo (relative only) and clear the cookie.
    const returnToCookie = getCookie(c, "oauth_return_to");
    const returnToPath = returnToCookie ? decodeURIComponent(returnToCookie) : "";
    const redirectPath = isRelativePath(returnToPath) ? returnToPath : defaultRedirect;
    clearCookie(c, "oauth_return_to", { secure: secureCookies });

    return c.redirect(redirectPath);
  });

  // ---- GET /api/auth/logout -----------------------------------------------
  routes.get("/api/auth/logout", async (c) => {
    const session = await getSession(c);
    log.info({ specialist_id: session?.specialistId ?? null }, "auth_logout");
    clearCookie(c, cookieName, { secure: secureCookies });
    const params = new URLSearchParams({
      client_id: auth0ClientId,
      returnTo: resolveBaseUrl(c),
    });
    return c.redirect(`https://${auth0Domain}/v2/logout?${params}`);
  });

  // ---- GET /api/auth/me ---------------------------------------------------
  routes.get("/api/auth/me", async (c) => {
    const session = await getSession(c);
    if (!session) return c.json({ error: "Not authenticated" }, 401);
    return c.json(publicSession(session));
  });

  // ---- e2e routes (only when enabled; always seal real sessions) ----------
  if (e2eTestMode) {
    routes.post("/api/auth/test-login", async (c) => {
      let body: Record<string, unknown>;
      try {
        body = (await c.req.json()) as Record<string, unknown>;
      } catch {
        return c.json({ error: "Invalid JSON body" }, 400);
      }
      const email = (body["email"] as string | undefined) ?? "";
      const auth0UserId =
        (body["auth0UserId"] as string | undefined) ??
        (body["auth0_user_id"] as string | undefined) ??
        (body["user_id"] as string | undefined) ?? "";
      if (!email || !auth0UserId) {
        return c.json({ error: "Missing email or auth0UserId" }, 400);
      }
      const session = {
        specialistId: (body["specialistId"] as string | null | undefined) ?? null,
        auth0UserId,
        email,
        ...(body["name"] ? { name: body["name"] as string } : {}),
      } as TSession;
      const sealed = await sealTSession(session);
      setSessionCookie(c, cookieName, sealed, { secure: secureCookies });
      return c.json({ ok: true, specialistId: session.specialistId });
    });

    routes.get("/dev-login", async (c) => {
      const email = c.req.query("email") || "e2e@localhost.test";
      const auth0UserId = c.req.query("auth0_user_id") || "auth0|e2e-dev";
      const session = { specialistId: null, auth0UserId, email } as unknown as TSession;
      const sealed = await sealTSession(session);
      setSessionCookie(c, cookieName, sealed, { secure: secureCookies });
      return c.redirect(defaultRedirect);
    });
  }

  return { routes, getSession, sealSession: sealTSession, unsealSession: unsealTSession };
}

/** Token-free error shape for logging — never leaks claims or token bytes. */
function sanitizeJwtError(err: unknown): { code: string; message: string } {
  if (err && typeof err === "object") {
    const e = err as { code?: unknown; name?: unknown; message?: unknown };
    const code =
      typeof e.code === "string" ? e.code
      : typeof e.name === "string" ? e.name
      : "JWTError";
    const message = typeof e.message === "string" ? e.message : "JWT verification failed";
    return { code, message };
  }
  return { code: "JWTError", message: "JWT verification failed" };
}

/** Strip nothing structural today — sessions carry no internal fields yet. */
function publicSession<T extends SessionBase>(session: T): Partial<T> {
  return session;
}
