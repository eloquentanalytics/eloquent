/**
 * Web gate middleware (SPEC §13.5).
 *
 * Gates browser access to the two HTML shells served by the surfaces mount
 * and the human static handler:
 *
 *   GET /        — agent console (eloquentsurfaces serves the agent dist)
 *   GET /app     — redirect to /app/
 *   GET /app/    — human dashboard SPA index.html
 *
 * Static assets under `/app/*` and `/_agent/*`, the public discovery
 * endpoints, and the JSON API at `/api/*` are out of scope: the gate
 * early-returns `next()` for any path other than the three above. Bearer
 * auth for `/api/*` continues to be applied by `createAuthMiddleware`.
 *
 * Behavior at the gated paths:
 *   - `Authorization: Bearer eqk-…` → run lookupApiKey (§5.2).
 *     - hit  ⇒ set specialistId on context, next()
 *     - miss ⇒ 401 (uniform with the API bearer middleware)
 *   - else if a valid session cookie unseals ⇒ next()
 *   - else 302 to /api/auth/login?returnTo=<currentPath>
 *
 * The current path is preserved across the OAuth round trip via the
 * `oauth_return_to` cookie set inside the auth-routes login handler.
 *
 * SPEC §16.6: the session cookie name is __Host-eq_account_session in
 * production (secureCookies=true) and eq_account_session in local dev.
 */

import type { MiddlewareHandler } from "hono";
import type postgres from "postgres";
import { lookupApiKey } from "../lib/api-keys.js";
import { unsealSession, sessionCookieName, getCookie } from "../lib/session.js";

const GATED_PATHS = new Set(["/", "/app", "/app/"]);

export interface WebGateOptions {
  db: postgres.Sql;
  auth0Secret: string;
  /** When true (production), reads the __Host-eq_account_session cookie. */
  secureCookies?: boolean;
}

export function createWebGateMiddleware(opts: WebGateOptions): MiddlewareHandler {
  const { db, auth0Secret, secureCookies = false } = opts;
  const cookieName = sessionCookieName(secureCookies);

  return async (c, next) => {
    const path = c.req.path;

    // Static assets under /app/* and /_agent/*, the JSON API, discovery
    // endpoints, and everything else: pass through untouched.
    if (!GATED_PATHS.has(path)) {
      return next();
    }

    // Bearer bypass (automation path). Reuses the same lookup the API
    // bearer middleware uses so failure modes are uniform.
    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7);
      if (!token) return c.json({ error: "Invalid or revoked API key" }, 401);
      const result = await lookupApiKey(db, token);
      if (!result) {
        return c.json({ error: "Invalid or revoked API key" }, 401);
      }
      c.set("specialistId", result.specialistId);
      return next();
    }

    // Session cookie path (browser users who completed OAuth).
    const sessionCookie = getCookie(c, cookieName);
    if (sessionCookie) {
      const session = await unsealSession(sessionCookie, auth0Secret);
      if (session) {
        c.set("specialistId", session.specialistId);
        return next();
      }
    }

    // Unauthenticated: redirect to /api/auth/login with the current path
    // preserved as returnTo. The login handler validates `returnTo` is a
    // safe relative path before stashing it in oauth_return_to.
    const returnTo = encodeURIComponent(path);
    return c.redirect(`/api/auth/login?returnTo=${returnTo}`, 302);
  };
}
