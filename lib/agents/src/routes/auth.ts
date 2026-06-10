/**
 * Auth0/OIDC routes for the agents service (SPEC §13.5).
 *
 * Routes mounted at `/`:
 *   GET /api/auth/login    — redirect to Auth0 /authorize
 *   GET /api/auth/callback — exchange code, verify ID token, read specialist, seal session
 *   GET /api/auth/logout   — clear session, redirect to Auth0 /v2/logout
 *   GET /api/auth/me       — current session as JSON (401 if absent)
 *
 * Mirrors lib/account/src/routes/auth.ts with one key difference: the
 * callback does NOT upsert the specialist. Agents doesn't own account.specialists
 * and has SELECT-only on that table. Instead the callback reads the existing
 * specialist by auth0_user_id. If no row exists the user hasn't created an
 * account yet — we redirect them to the account service to do so.
 *
 * CRITICAL: every `c.header("Set-Cookie", ...)` call in this file MUST pass
 * `{ append: true }`. See the comment in lib/agents/src/lib/session.ts.
 */

import { Hono } from "hono";
import type postgres from "postgres";
import { nanoid } from "nanoid";
import { jwtVerify, createRemoteJWKSet, type JWTPayload } from "jose";
import {
  sealSession,
  setSessionCookie,
  clearSessionCookie,
  getAuthenticatedUser,
  getCookie,
  type SessionData,
} from "../lib/session.js";
import { autoWhitelistOwner, type TailAutoWhitelistConfig } from "eloquentsurfaces";

export interface AuthRoutesOptions {
  db: postgres.Sql;
  auth0Domain: string;
  auth0ClientId: string;
  auth0ClientSecret: string;
  auth0Secret: string;
  /** Canonical base URL of this deployment. Must match the Auth0 callback URL. */
  appBaseUrl: string;
  /** Base URL of the account service — used to redirect new users to sign up. */
  accountBaseUrl: string;
  /** When true, Set-Cookie carries `; Secure`. False in local dev (no HTTPS). */
  secureCookies?: boolean;
  /** Optional tail auto-whitelist config (SPEC §5.2). */
  tailAutoWhitelist?: TailAutoWhitelistConfig;
}

/**
 * Validate a `returnTo` query value as a safe relative path before issuing a
 * redirect — defeats open-redirect tricks where the param is `//evil.com` or
 * `https://evil.com`. Copied from lib/account/src/routes/auth.ts.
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
    accountBaseUrl,
    secureCookies = true,
  } = opts;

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
    const res = c.redirect(`https://${auth0Domain}/authorize?${params}`);

    // CSRF state cookie (10-minute lifetime — plenty for the round trip).
    res.headers.append(
      "Set-Cookie",
      `oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secureSuffix}`,
    );

    // Persist a safe `returnTo` so the callback can hop the browser back to
    // the originally requested path.
    const returnTo = c.req.query("returnTo") || "";
    if (isRelativePath(returnTo)) {
      res.headers.append(
        "Set-Cookie",
        `oauth_return_to=${encodeURIComponent(returnTo)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secureSuffix}`,
      );
    }

    return res;
  });

  // ---- GET /api/auth/callback ---------------------------------------------
  auth.get("/api/auth/callback", async (c) => {
    // CSRF check against the cookie we set in /login.
    const stateParam = c.req.query("state");
    const stateCookie = getCookie(c, "oauth_state");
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

    const code = c.req.query("code");
    if (!code) return c.json({ error: "Missing authorization code" }, 400);

    // Token exchange. redirect_uri must match the /authorize call exactly.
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
      const text = await tokenRes.text();
      console.error("agents: Auth0 token exchange failed:", text);
      return c.json({ error: "Authentication failed" }, 401);
    }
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
    try {
      const { payload: verified } = await jwtVerify(tokens.id_token, jwks, {
        issuer: `https://${auth0Domain}/`,
        audience: auth0ClientId,
      });
      payload = verified as typeof payload;
    } catch (err) {
      console.error("agents: ID token verification failed:", err);
      return c.json({ error: "Invalid ID token" }, 401);
    }

    if (!payload.sub || !payload.email) {
      return c.json({ error: "ID token missing sub/email" }, 401);
    }

    // Read existing specialist by auth0_user_id. Agents has SELECT-only on
    // account.specialists — it does not upsert. If no row exists the user
    // must sign up via the account service first.
    const rows = await db`
      SELECT id, email
      FROM account.specialists
      WHERE auth0_user_id = ${payload.sub}
        AND disabled_at IS NULL
        AND owner_id IS NULL
      LIMIT 1
    `;

    if (rows.length === 0) {
      // User has no account yet. Redirect to account service so they can
      // sign up. On return they can log in here again.
      return c.redirect(`${accountBaseUrl}/api/auth/login`, 302);
    }

    const specialist = rows[0];

    const sessionData: SessionData = {
      specialistId: specialist.id as string,
      auth0UserId: payload.sub,
      email: payload.email,
      ...(payload.name ? { name: payload.name } : {}),
      ...(payload.picture ? { picture: payload.picture } : {}),
    };

    const sealed = await sealSession(sessionData, auth0Secret);
    setSessionCookie(c, sealed, { secure: secureCookies });

    // Tail auto-whitelist: if the owner just logged in, whitelist their IP.
    // Surfaces reads TAIL_API_KEY / TAIL_BASE_URL from process.env — no
    // per-service config plumbing required.
    {
      const clientIp = c.req.header("x-forwarded-for")?.split(",")[0]?.trim()
        ?? c.req.header("x-real-ip") ?? "";
      if (clientIp) {
        autoWhitelistOwner(
          opts.tailAutoWhitelist ?? {},
          payload.sub,
          clientIp,
          payload.email,
        );
      }
    }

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
  auth.get("/api/auth/logout", (c) => {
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
      specialistId: user.specialistId,
      email: user.email,
      ...(user.name ? { name: user.name } : {}),
      ...(user.picture ? { picture: user.picture } : {}),
    });
  });

  return auth;
}
