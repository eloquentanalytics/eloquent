import type { MiddlewareHandler } from "hono";
import type postgres from "postgres";
import { lookupApiKey } from "../lib/api-keys.js";
import { unsealSession, getCookie, sessionCookieName } from "../lib/session.js";

declare module "hono" {
  interface ContextVariableMap {
    specialistId: string | null;
  }
}

/**
 * API auth middleware (SPEC §5.1, §13.5, §16.6).
 *
 * Accepts either path:
 *   - `Authorization: Bearer eqk-…` → §5.2 lookup against api_keys (the
 *     primary path for programmatic clients).
 *   - A valid sealed session cookie set by the OAuth callback → the
 *     browser-shell path (the human dashboard at /app/* and the agent
 *     console at / both call /api/* with the cookie).
 *
 * Either path attaches `specialistId` to the context. Auth failures
 * collapse to a single 401 — no detail about why. When BOTH are present
 * Bearer wins so a key explicitly attached by the agent console's
 * automation form overrides any leftover session cookie.
 *
 * The `secureCookies` flag controls which cookie name is read (SPEC §16.6):
 * true  → `__Host-eq_account_session` (production)
 * false → `eq_account_session` (local dev)
 */
export function createAuthMiddleware(
  db: postgres.Sql,
  opts: { auth0Secret?: string; secureCookies?: boolean } = {},
): MiddlewareHandler {
  const { auth0Secret, secureCookies = false } = opts;
  const cookieName = sessionCookieName(secureCookies);
  return async (c, next) => {
    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7);
      if (!token) return c.json({ error: "Authentication required" }, 401);
      const result = await lookupApiKey(db, token);
      if (!result) return c.json({ error: "Invalid or revoked API key" }, 401);
      c.set("specialistId", result.specialistId);
      return next();
    }

    if (auth0Secret) {
      const sessionCookie = getCookie(c, cookieName);
      if (sessionCookie) {
        const session = await unsealSession(sessionCookie, auth0Secret);
        if (session) {
          c.set("specialistId", session.specialistId);
          return next();
        }
      }
    }

    return c.json({ error: "Authentication required" }, 401);
  };
}

/**
 * `requireOwner` (SPEC §5.3): pass iff the caller IS the row OR the caller
 * OWNS the row (the target's `owner_id` equals the caller's specialistId).
 * Authority flows downward only — an agent cannot act on its owner.
 */
export function createRequireOwner(db: postgres.Sql): MiddlewareHandler {
  return async (c, next) => {
    const callerSpecialistId = c.get("specialistId");
    if (!callerSpecialistId) return c.json({ error: "Access denied" }, 403);

    const targetId = c.req.param("id");
    if (!targetId) return c.json({ error: "Access denied" }, 403);

    if (targetId === callerSpecialistId) {
      await next();
      return;
    }

    const [row] = await db`
      SELECT owner_id FROM specialists WHERE id = ${targetId} LIMIT 1
    `;
    if (!row) return c.json({ error: "Access denied" }, 403);
    if ((row.owner_id as string | null) === callerSpecialistId) {
      await next();
      return;
    }

    return c.json({ error: "Access denied" }, 403);
  };
}
