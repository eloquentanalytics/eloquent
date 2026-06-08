/**
 * Bearer token resolution middleware (SPEC §4).
 *
 * Identical pattern to account/complete: read from account.api_keys,
 * check key gates (revoked_at, expires_at) and specialist gates
 * (disabled_at, including the transitive owner kill switch), and
 * attach specialistId and isOwner to context.
 *
 * Master key bypass via ELOQUENT_API_KEY.
 */

import type { MiddlewareHandler } from "hono";
import type postgres from "postgres";
import { createHash } from "node:crypto";

declare module "hono" {
  interface ContextVariableMap {
    specialistId: string | null;
    isOwner: boolean;
  }
}

/**
 * Create the auth middleware.
 *
 * @param db - postgres.js instance with SELECT grant on account.api_keys and account.specialists
 * @param eloquentApiKey - master key for admin bypass
 */
export function createAuthMiddleware(
  db: postgres.Sql,
  eloquentApiKey: string,
): MiddlewareHandler {
  return async (c, next) => {
    const authHeader = c.req.header("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return c.json({ error: "Missing or invalid Authorization header" }, 401);
    }
    const token = authHeader.slice(7);
    if (!token) {
      return c.json({ error: "Missing or invalid Authorization header" }, 401);
    }

    // Master key bypass (SPEC §4.1)
    if (token === eloquentApiKey) {
      c.set("specialistId", null);
      c.set("isOwner", true);
      return next();
    }

    // Hash the token and look up in account.api_keys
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

    const row = rows[0];

    // Key gates
    if (row.revoked_at) {
      return c.json({ error: "API key has been revoked" }, 401);
    }
    if (row.expires_at && new Date(row.expires_at) < new Date()) {
      return c.json({ error: "API key has expired" }, 401);
    }

    // Specialist gates
    if (row.specialist_disabled_at) {
      return c.json({ error: "Specialist is disabled" }, 401);
    }
    // Transitive owner kill switch
    if (row.owner_disabled_at) {
      return c.json({ error: "Owner is disabled" }, 401);
    }

    const specialistId = row.specialist_id as string;
    // An owner has owner_id IS NULL; an agent has owner_id IS NOT NULL
    const isOwner = row.owner_id === null;

    c.set("specialistId", specialistId);
    c.set("isOwner", isOwner);

    // Update last_used_at (best-effort, non-blocking)
    db`UPDATE account.api_keys SET last_used_at = now() WHERE key_hash = ${keyHash}`.catch(() => {});

    return next();
  };
}
