/**
 * Tail auth middleware (SPEC §5).
 *
 * Three auth paths, checked in order:
 *   1. Master key — bearer token equals ELOQUENT_API_KEY
 *   2. Whitelist by token hash — SHA-256 of bearer matches tail.whitelist
 *   3. Whitelist by IP address — caller IP matches tail.whitelist
 *
 * If none match, 403. The health endpoint is the only unauthenticated route.
 */

import type { MiddlewareHandler } from "hono";
import type postgres from "postgres";
import { hashKey } from "eloquentsurfaces/auth";

/** Auth result attached to the Hono context */
export interface TailAuth {
  /** "master" | "token" | "ip" */
  method: "master" | "token" | "ip";
  /** Whitelist row ID (null for master key) */
  whitelistId: string | null;
  /** Scopes from the whitelist row (full access for master key) */
  scopes: { services: string | string[]; level: string };
  /** Label from the whitelist row */
  label: string | null;
}

declare module "hono" {
  interface ContextVariableMap {
    tailAuth: TailAuth;
  }
}

const FULL_SCOPES = { services: "*" as const, level: "debug" };

function getClientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  return (
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
    c.req.header("x-real-ip") ??
    "unknown"
  );
}

export function createTailAuthMiddleware(
  db: postgres.Sql,
  eloquentApiKey: string,
): MiddlewareHandler {
  return async (c, next) => {
    const authHeader = c.req.header("Authorization");
    let token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;

    // Browser WebSocket API cannot set custom headers. Support fallbacks:
    // - Sec-WebSocket-Protocol: bearer-<token> (agent console)
    // - ?token=<token> query param (human dashboard)
    if (!token) {
      const proto = c.req.header("sec-websocket-protocol") ?? "";
      const bearerProto = proto.split(",").map((s) => s.trim()).find((s) => s.startsWith("bearer-"));
      if (bearerProto) token = bearerProto.slice(7);
    }
    if (!token) {
      const url = new URL(c.req.url, "http://localhost");
      const qToken = url.searchParams.get("token") ?? url.searchParams.get("access_token");
      if (qToken) token = qToken;
    }

    // 1. Master key (SPEC §5.1 path 1). Per auth.md §3.2 the master key
    // matches only when configured and non-empty — `eloquentApiKey &&`
    // guards the unset/empty case so a blank token never authorizes.
    if (eloquentApiKey && token === eloquentApiKey) {
      c.set("tailAuth", {
        method: "master",
        whitelistId: null,
        scopes: FULL_SCOPES,
        label: "master-key",
      });
      return next();
    }

    // 2. Whitelist by token hash (SPEC §5.1 path 2). hashKey is the module's
    // unsalted lowercase-hex SHA-256 of the full token — byte-identical to
    // the prior local createHash, so existing token_hash rows still match.
    if (token) {
      const keyHash = hashKey(token);
      const rows = await db`
        SELECT id, label, scopes, is_active, expires_at
        FROM tail.whitelist
        WHERE auth_type = 'token'
          AND token_hash = ${keyHash}
          AND is_active = true
          AND (expires_at IS NULL OR expires_at > now())
        LIMIT 1
      `;

      if (rows.length > 0) {
        const row = rows[0];
        c.set("tailAuth", {
          method: "token",
          whitelistId: row.id as string,
          scopes: row.scopes as { services: string | string[]; level: string },
          label: row.label as string,
        });
        return next();
      }
    }

    // 3. Whitelist by IP address (SPEC §5.1 path 3)
    const clientIp = getClientIp(c);
    if (clientIp !== "unknown") {
      const rows = await db`
        SELECT id, label, scopes, is_active, expires_at
        FROM tail.whitelist
        WHERE auth_type = 'ip'
          AND ip_address = ${clientIp}
          AND is_active = true
          AND (expires_at IS NULL OR expires_at > now())
        LIMIT 1
      `;

      if (rows.length > 0) {
        const row = rows[0];
        c.set("tailAuth", {
          method: "ip",
          whitelistId: row.id as string,
          scopes: row.scopes as { services: string | string[]; level: string },
          label: row.label as string,
        });
        return next();
      }
    }

    // No auth path matched
    return c.json({ error: "Forbidden" }, 403);
  };
}

/**
 * Require master key for admin routes (whitelist management, connections).
 */
export function requireMasterKey(): MiddlewareHandler {
  return async (c, next) => {
    const auth = c.get("tailAuth");
    if (!auth || auth.method !== "master") {
      return c.json({ error: "Master key required" }, 403);
    }
    return next();
  };
}
