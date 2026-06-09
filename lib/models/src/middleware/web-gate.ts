/**
 * Web gate middleware for the models service.
 *
 * Gates browser access to the HTML shells:
 *   GET /        — agent console
 *   GET /app     — redirect to /app/
 *   GET /app/    — human dashboard
 *
 * Mirrors lib/agents/src/middleware/web-gate.ts.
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

    if (!GATED_PATHS.has(path)) {
      return next();
    }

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
      if (row.expires_at && new Date(row.expires_at as string) < new Date()) {
        return c.json({ error: "Invalid or revoked API key" }, 401);
      }
      if (row.specialist_disabled_at) return c.json({ error: "Invalid or revoked API key" }, 401);
      if (row.owner_disabled_at) return c.json({ error: "Invalid or revoked API key" }, 401);

      c.set("specialistId", row.specialist_id as string);
      return next();
    }

    const sessionCookie = getCookie(c, SESSION_COOKIE_NAME);
    if (sessionCookie) {
      const session = await unsealSession(sessionCookie, auth0Secret);
      if (session) {
        c.set("specialistId", session.specialistId);
        return next();
      }
    }

    const returnTo = encodeURIComponent(path);
    return c.redirect(`/api/auth/login?returnTo=${returnTo}`, 302);
  };
}
