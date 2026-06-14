/**
 * Web gate middleware (SPEC §13.5).
 *
 * Gates browser access to the two HTML shells served by the surfaces mount
 * and the human static handler:
 *
 *   GET /           — agent console (eloquentsurfaces serves the agent dist)
 *   GET /app        — redirect to /app/
 *   GET /app/       — human dashboard SPA index.html
 *   GET /app/<seg>  — extensionless client-side routes (SPA fallback, §13.2)
 *
 * Static assets under `/app/*` and `/_agent/*` (files with an extension like
 * .css/.js/.png) are intentionally public — the gate skips them. Bearer auth
 * for `/api/*` is handled by `createAuthMiddleware`.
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

/**
 * Exact paths that are always gated (the agent shell at `/` and the
 * human SPA root at `/app` / `/app/`).
 */
const GATED_PATHS = new Set(["/", "/app", "/app/"]);

/**
 * Returns true when `path` is a gated HTML route.
 *
 * In addition to the three exact paths above, any extensionless segment
 * under `/app/` is a client-side SPA route that the fallback handler
 * resolves to `index.html` (SPEC §13.2). These must be gated exactly like
 * `/app/` so the fallback does not become an unauthenticated shell hole.
 *
 * Static assets (paths whose final segment contains a `.`, e.g.
 * `/app/styles.css`, `/app/app.js`) are intentionally excluded — they are
 * public per §13.5 and served directly by serveStatic without auth.
 */
function isGated(path: string): boolean {
  if (GATED_PATHS.has(path)) return true;
  // Match /app/<segment> where the segment has no file extension.
  if (path.startsWith("/app/")) {
    const segment = path.slice("/app/".length);
    // Non-empty segment with no dot → extensionless client route.
    return segment.length > 0 && !segment.includes(".");
  }
  return false;
}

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

    // Static assets, the JSON API, discovery endpoints, and everything else
    // that is not a gated HTML shell route: pass through untouched.
    if (!isGated(path)) {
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
