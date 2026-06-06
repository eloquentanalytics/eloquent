import type { MiddlewareHandler } from "hono";
import type postgres from "postgres";
import { lookupApiKey } from "../lib/api-keys.js";

declare module "hono" {
  interface ContextVariableMap {
    specialistId: string | null;
  }
}

/**
 * Bearer-token middleware (SPEC §5.1). Extracts the token, runs the
 * §5.2 lookup, attaches `specialistId` to the request context. Auth
 * failures collapse to a single 401 — no detail about why.
 */
export function createAuthMiddleware(db: postgres.Sql): MiddlewareHandler {
  return async (c, next) => {
    const authHeader = c.req.header("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return c.json({ error: "Authentication required" }, 401);
    }

    const token = authHeader.slice(7);
    if (!token) {
      return c.json({ error: "Authentication required" }, 401);
    }

    const result = await lookupApiKey(db, token);
    if (!result) {
      return c.json({ error: "Invalid or revoked API key" }, 401);
    }

    c.set("specialistId", result.specialistId);

    await next();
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
