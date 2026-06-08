/**
 * Web gate middleware for the agents service.
 *
 * Gates browser access to the HTML shells:
 *
 *   GET /        — agent console
 *   GET /app     — redirect to /app/
 *   GET /app/    — human dashboard SPA index.html
 *
 * All other paths (static assets under /app/*, /_agent/*, the JSON API
 * at /api/*, discovery endpoints, etc.) pass through untouched.
 *
 * Behavior at the gated paths:
 *   - `Authorization: Bearer …` with a valid api key ⇒ next()
 *     (Bearer lookup reuses account.api_keys via SELECT, same as the API
 *     bearer middleware — consistent failure modes)
 *   - else if a valid session cookie unseals ⇒ next()
 *   - else 302 to /api/auth/login?returnTo=<currentPath>
 *
 * Mirrors lib/account/src/middleware/web-gate.ts. The Bearer bypass uses
 * the same account.api_keys lookup so automation keys work for both the
 * JSON API and the web shells uniformly.
 */

import type { MiddlewareHandler } from "hono";
import type postgres from "postgres";
import { createHash } from "node:crypto";
import { unsealSession, SESSION_COOKIE_NAME, getCookie } from "../lib/session.js";

const GATED_PATHS = new Set(["/", "/app", "/app/"]);

export interface WebGateOptions {
  db: postgres.Sql;
  auth0Secret: string;
}

export function createWebGateMiddleware(opts: WebGateOptions): MiddlewareHandler {
  const { db, auth0Secret } = opts;

  return async (c, next) => {
    const path = c.req.path;

    // Static assets under /app/* and /_agent/*, the JSON API, and
    // everything else: pass through untouched.
    if (!GATED_PATHS.has(path)) {
      return next();
    }

    // Bearer bypass (automation / headless path). Look up the key in
    // account.api_keys the same way the API bearer middleware does so
    // failure modes are uniform.
    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7);
      if (!token) return c.json({ error: "Invalid or revoked API key" }, 401);

      const keyHash = createHash("sha256").update(token).digest("hex");
      const rows = await db`
        SELECT
          k.specialist_id,
          k.revoked_at,
          k.expires_at,
          s.disabled_at AS specialist_disabled_at,
          s.owner_id,
          owner.disabled_at AS owner_disabled_at
        FROM account.api_keys k
        JOIN account.specialists s ON s.id = k.specialist_id
        LEFT JOIN account.specialists owner ON owner.id = s.owner_id
        WHERE k.key_hash = ${keyHash}
        LIMIT 1
      `;

      if (rows.length === 0) {
        return c.json({ error: "Invalid or revoked API key" }, 401);
      }

      const row = rows[0];
      if (row.revoked_at) return c.json({ error: "Invalid or revoked API key" }, 401);
      if (row.expires_at && new Date(row.expires_at) < new Date()) {
        return c.json({ error: "Invalid or revoked API key" }, 401);
      }
      if (row.specialist_disabled_at) return c.json({ error: "Invalid or revoked API key" }, 401);
      if (row.owner_disabled_at) return c.json({ error: "Invalid or revoked API key" }, 401);

      c.set("specialistId", row.specialist_id as string);
      return next();
    }

    // Session cookie path (browser users who completed OAuth).
    const sessionCookie = getCookie(c, SESSION_COOKIE_NAME);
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
