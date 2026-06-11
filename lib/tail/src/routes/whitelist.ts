/**
 * Whitelist management routes (SPEC §8.3–§8.6).
 *
 * All routes require master key auth. The previous `POST /api/whitelist/auto`
 * cross-service hook has been removed — tail now self-hosts Auth0 and the
 * owner auto-whitelist write happens in-process inside the OIDC
 * `onSessionCreated` hook (see `src/app.ts` and SPEC §5.2).
 */

import { Hono } from "hono";
import type postgres from "postgres";
import { createHash, randomUUID } from "node:crypto";
import { requireMasterKey } from "../middleware/auth.js";
import type { ConnectionTracker } from "../lib/connections.js";

interface WhitelistDeps {
  db: postgres.Sql;
  connections: ConnectionTracker;
  ownerSubject?: string;
}

export function createWhitelistRoutes(deps: WhitelistDeps): Hono {
  const { db, connections } = deps;
  // ownerSubject is retained on WhitelistDeps for backward compatibility but
  // is no longer used here (the auto-whitelist now lives in the OIDC
  // onSessionCreated hook in src/app.ts).
  void deps.ownerSubject;
  const app = new Hono();

  // All whitelist routes require master key
  app.use("/api/whitelist/*", requireMasterKey());
  app.use("/api/connections/*", requireMasterKey());
  app.get("/api/connections", requireMasterKey());

  // GET /api/whitelist — list all entries (SPEC §8.3)
  app.get("/api/whitelist", async (c) => {
    const rows = await db`
      SELECT id, label, auth_type, ip_address, scopes, is_active, is_auto,
             created_at, updated_at, expires_at
      FROM tail.whitelist
      ORDER BY created_at DESC
    `;

    return c.json({
      entries: rows.map((r) => ({
        id: r.id,
        label: r.label,
        auth_type: r.auth_type,
        ip_address: r.auth_type === "ip" ? r.ip_address : undefined,
        scopes: r.scopes,
        is_active: r.is_active,
        is_auto: r.is_auto,
        created_at: r.created_at,
        updated_at: r.updated_at,
        expires_at: r.expires_at,
      })),
    });
  });

  // POST /api/whitelist — add a token-based entry (SPEC §8.4)
  app.post("/api/whitelist", async (c) => {
    const body = await c.req.json<{
      label: string;
      token?: string;
      auth_type?: "token" | "ip";
      ip_address?: string;
      scopes?: { services: string | string[]; level: string };
      expires_at?: string;
    }>();

    if (!body.label) {
      return c.json({ error: "label is required" }, 400);
    }

    const authType = body.auth_type ?? "token";

    if (authType === "token") {
      if (!body.token) {
        return c.json({ error: "token is required for auth_type=token" }, 400);
      }

      const tokenHash = createHash("sha256").update(body.token).digest("hex");
      const scopes = body.scopes ?? { services: "*", level: "debug" };
      const id = randomUUID();

      await db`
        INSERT INTO tail.whitelist (id, label, auth_type, token_hash, scopes, expires_at)
        VALUES (${id}, ${body.label}, 'token', ${tokenHash}, ${JSON.stringify(scopes)}, ${body.expires_at ?? null})
      `;

      return c.json(
        {
          id,
          label: body.label,
          auth_type: "token",
          token: body.token,
          scopes,
          is_active: true,
          created_at: new Date().toISOString(),
          expires_at: body.expires_at ?? null,
        },
        201,
      );
    }

    if (authType === "ip") {
      if (!body.ip_address) {
        return c.json({ error: "ip_address is required for auth_type=ip" }, 400);
      }

      const scopes = body.scopes ?? { services: "*", level: "debug" };
      const id = randomUUID();

      await db`
        INSERT INTO tail.whitelist (id, label, auth_type, ip_address, scopes, expires_at)
        VALUES (${id}, ${body.label}, 'ip', ${body.ip_address}, ${JSON.stringify(scopes)}, ${body.expires_at ?? null})
      `;

      return c.json(
        {
          id,
          label: body.label,
          auth_type: "ip",
          ip_address: body.ip_address,
          scopes,
          is_active: true,
          created_at: new Date().toISOString(),
          expires_at: body.expires_at ?? null,
        },
        201,
      );
    }

    return c.json({ error: "auth_type must be 'token' or 'ip'" }, 400);
  });

  // DELETE /api/whitelist/:id (SPEC §8.5)
  app.delete("/api/whitelist/:id", async (c) => {
    const id = c.req.param("id");

    const rows = await db`
      DELETE FROM tail.whitelist WHERE id = ${id} RETURNING id
    `;

    if (rows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }

    // Terminate active connections from this whitelist entry
    await connections.disconnectByWhitelist(id);

    return c.json({ deleted: true, id });
  });

  // PATCH /api/whitelist/:id (SPEC §8.6)
  app.patch("/api/whitelist/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json<{
      label?: string;
      scopes?: { services: string | string[]; level: string };
      is_active?: boolean;
      expires_at?: string | null;
    }>();

    // Dynamic update via COALESCE
    const rows = await db`
      UPDATE tail.whitelist
      SET
        label = COALESCE(${body.label ?? null}, label),
        scopes = COALESCE(${body.scopes ? JSON.stringify(body.scopes) : null}::jsonb, scopes),
        is_active = COALESCE(${body.is_active ?? null}, is_active),
        expires_at = CASE
          WHEN ${body.expires_at !== undefined} THEN ${body.expires_at ?? null}::timestamptz
          ELSE expires_at
        END,
        updated_at = now()
      WHERE id = ${id}
      RETURNING id, label, auth_type, scopes, is_active, expires_at, updated_at
    `;

    if (rows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }

    const row = rows[0];

    // Re-evaluate active connections against new scopes
    if (body.scopes !== undefined || body.is_active !== undefined) {
      await connections.reevaluateWhitelist(
        id,
        row.scopes as { services: string | string[]; level: string },
        row.is_active as boolean,
      );
    }

    return c.json(row);
  });

  // GET /api/connections — list active connections (SPEC §8.7)
  app.get("/api/connections", async (c) => {
    const active = connections.list();
    return c.json({
      connections: active.map((conn) => ({
        id: conn.id,
        whitelist_id: conn.whitelistId,
        transport: conn.transport,
        filters: conn.filters.raw,
        remote_addr: conn.remoteAddr,
        connected_at: conn.connectedAt.toISOString(),
        lines_sent: conn.linesSent,
      })),
    });
  });

  // DELETE /api/connections/:id — force disconnect (SPEC §8.8)
  app.delete("/api/connections/:id", async (c) => {
    const id = c.req.param("id");
    const disconnected = await connections.forceDisconnect(id);
    if (!disconnected) {
      return c.json({ error: "Connection not found" }, 404);
    }
    return c.json({ disconnected: true, id });
  });

  return app;
}
