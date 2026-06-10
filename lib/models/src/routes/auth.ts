/**
 * Auth0/OIDC routes for the models service.
 *
 * Routes mounted at `/`:
 *   GET /api/auth/login    — redirect to Auth0 /authorize
 *   GET /api/auth/callback — exchange code, verify ID token, read specialist, seal session
 *   GET /api/auth/logout   — clear session, redirect to Auth0 /v2/logout
 *   GET /api/auth/me       — current session as JSON (401 if absent)
 *
 * Mirrors lib/agents/src/routes/auth.ts — same pattern, different cookie name.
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
  appBaseUrl: string;
  accountBaseUrl: string;
  secureCookies?: boolean;
  /** Optional tail auto-whitelist config (SPEC §5.2). */
  tailAutoWhitelist?: TailAutoWhitelistConfig;
}

function isRelativePath(path: string): boolean {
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

  const jwks = createRemoteJWKSet(
    new URL(`https://${auth0Domain}/.well-known/jwks.json`),
  );

  const auth = new Hono();
  const secureSuffix = secureCookies ? "; Secure" : "";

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

    res.headers.append(
      "Set-Cookie",
      `oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secureSuffix}`,
    );

    const returnTo = c.req.query("returnTo") || "";
    if (isRelativePath(returnTo)) {
      res.headers.append(
        "Set-Cookie",
        `oauth_return_to=${encodeURIComponent(returnTo)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secureSuffix}`,
      );
    }

    return res;
  });

  auth.get("/api/auth/callback", async (c) => {
    const stateParam = c.req.query("state");
    const stateCookie = getCookie(c, "oauth_state");
    if (!stateParam || !stateCookie || stateParam !== stateCookie) {
      return c.json({ error: "Invalid OAuth state" }, 403);
    }

    c.header(
      "Set-Cookie",
      `oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureSuffix}`,
      { append: true },
    );

    const code = c.req.query("code");
    if (!code) return c.json({ error: "Missing authorization code" }, 400);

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
      console.error("models: Auth0 token exchange failed:", text);
      return c.json({ error: "Authentication failed" }, 401);
    }
    const tokens = (await tokenRes.json()) as {
      id_token: string;
      access_token?: string;
    };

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
      console.error("models: ID token verification failed:", err);
      return c.json({ error: "Invalid ID token" }, 401);
    }

    if (!payload.sub || !payload.email) {
      return c.json({ error: "ID token missing sub/email" }, 401);
    }

    const rows = await db`
      SELECT id, email
      FROM account.specialists
      WHERE auth0_user_id = ${payload.sub}
        AND disabled_at IS NULL
        AND owner_id IS NULL
      LIMIT 1
    `;

    if (rows.length === 0) {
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

  auth.get("/api/auth/logout", (c) => {
    clearSessionCookie(c, { secure: secureCookies });
    const params = new URLSearchParams({
      client_id: auth0ClientId,
      returnTo: appBaseUrl,
    });
    return c.redirect(`https://${auth0Domain}/v2/logout?${params}`);
  });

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
