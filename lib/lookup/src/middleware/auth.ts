import { createHash } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import type postgres from "postgres";

declare module "hono" {
  interface ContextVariableMap {
    specialistId: string | null;
    isOwner: boolean;
    isMaster: boolean;
  }
}

export function createAuthMiddleware(
  db: postgres.Sql,
  eloquentApiKey: string,
): MiddlewareHandler {
  return async (c, next) => {
    const header = c.req.header("Authorization");
    if (!header?.startsWith("Bearer ")) {
      return c.json({ error: "Missing or invalid Authorization header" }, 401);
    }
    const token = header.slice(7);
    if (!token) {
      return c.json({ error: "Missing or invalid Authorization header" }, 401);
    }

    if (token === eloquentApiKey) {
      c.set("specialistId", null);
      c.set("isOwner", true);
      c.set("isMaster", true);
      return next();
    }

    const keyHash = createHash("sha256").update(token).digest("hex");
    const rows = await db`
      SELECT
        k.specialist_id,
        k.revoked_at,
        k.expires_at,
        s.owner_id,
        s.disabled_at AS specialist_disabled_at,
        owner.disabled_at AS owner_disabled_at
      FROM account.api_keys k
      JOIN account.specialists s ON s.id = k.specialist_id
      LEFT JOIN account.specialists owner ON owner.id = s.owner_id
      WHERE k.key_hash = ${keyHash}
      LIMIT 1
    `;

    if (rows.length === 0) {
      return c.json({ error: "Invalid bearer token" }, 401);
    }
    const row = rows[0]!;

    if (row.revoked_at) {
      return c.json({ error: "API key has been revoked" }, 401);
    }
    if (row.expires_at && new Date(row.expires_at as string) < new Date()) {
      return c.json({ error: "API key has expired" }, 401);
    }
    if (row.specialist_disabled_at) {
      return c.json({ error: "Specialist is disabled" }, 401);
    }
    if (row.owner_disabled_at) {
      return c.json({ error: "Owner is disabled" }, 401);
    }

    c.set("specialistId", row.specialist_id as string);
    c.set("isOwner", row.owner_id === null);
    c.set("isMaster", false);

    db`UPDATE account.api_keys SET last_used_at = now() WHERE key_hash = ${keyHash}`.catch(() => {});

    return next();
  };
}

/**
 * Gate for write/admin endpoints (§7): master key only in v1.
 * Place after `createAuthMiddleware` so `isMaster` is set.
 */
export const requireMaster: MiddlewareHandler = async (c, next) => {
  if (!c.get("isMaster")) {
    return c.json({ error: "Master key required" }, 403);
  }
  return next();
};
