import type { MiddlewareHandler } from "hono";
import type postgres from "postgres";
import { lookupApiKey } from "../lib/api-keys.js";

declare module "hono" {
  interface ContextVariableMap {
    specialistId: string | null;
    role: string | null;
    isAdmin: boolean;
  }
}

/**
 * Create auth middleware that extracts Bearer token, resolves specialist,
 * and sets specialistId/role/isAdmin on the Hono context.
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
    c.set("role", result.role);
    c.set("isAdmin", result.role === "admin");

    await next();
  };
}

/**
 * Require admin role for write endpoints.
 */
export const requireAdmin: MiddlewareHandler = async (c, next) => {
  if (!c.get("isAdmin")) {
    return c.json({ error: "Admin access required" }, 403);
  }
  await next();
};

/**
 * Require that the authenticated specialist is either the owner (matching :id param)
 * or an admin.
 */
export const requireOwnerOrAdmin: MiddlewareHandler = async (c, next) => {
  const specialistId = c.get("specialistId");
  const paramId = c.req.param("id");
  const isAdmin = c.get("isAdmin");

  if (!isAdmin && specialistId !== paramId) {
    return c.json({ error: "Access denied" }, 403);
  }

  await next();
};
