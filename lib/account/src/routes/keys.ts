import { Hono } from "hono";
import type postgres from "postgres";
import { requireAdmin, requireOwnerOrAdmin } from "../middleware/auth.js";
import {
  createApiKey,
  createServiceKey,
  revokeApiKey,
  listApiKeys,
  listServiceKeys,
} from "../lib/api-keys.js";

export function createKeyRoutes(db: postgres.Sql): Hono {
  const app = new Hono();

  // Issue key for a specialist (owner or admin)
  app.post("/api/specialists/:id/keys", requireOwnerOrAdmin, async (c) => {
    const specialistId = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));
    const label = typeof body.label === "string" && body.label.trim()
      ? body.label.trim().slice(0, 64)
      : "";

    const result = await createApiKey(db, specialistId, label);

    return c.json({
      id: result.id,
      key: result.plaintextKey,
      key_prefix: result.keyPrefix,
      label: result.label,
      created_at: result.createdAt,
      warning: "Store this key securely. It will not be shown again.",
    }, 201);
  });

  // List specialist's keys (owner or admin)
  app.get("/api/specialists/:id/keys", requireOwnerOrAdmin, async (c) => {
    const specialistId = c.req.param("id");
    const keys = await listApiKeys(db, specialistId);
    return c.json(keys);
  });

  // Revoke a specialist's key (owner or admin)
  app.delete("/api/specialists/:id/keys/:keyId", requireOwnerOrAdmin, async (c) => {
    const specialistId = c.req.param("id");
    const keyId = c.req.param("keyId");

    const revoked = await revokeApiKey(db, keyId, specialistId);
    if (!revoked) {
      return c.json({ error: "Key not found or already revoked" }, 404);
    }

    return c.json({ revoked: true });
  });

  // Issue service key (admin only)
  app.post("/api/keys", requireAdmin, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const label = typeof body.label === "string" && body.label.trim()
      ? body.label.trim().slice(0, 64)
      : "";

    const result = await createServiceKey(db, label);

    return c.json({
      id: result.id,
      key: result.plaintextKey,
      key_prefix: result.keyPrefix,
      label: result.label,
      created_at: result.createdAt,
      warning: "Store this key securely. It will not be shown again.",
    }, 201);
  });

  // List service keys (admin only)
  app.get("/api/keys", requireAdmin, async (c) => {
    const keys = await listServiceKeys(db);
    return c.json(keys);
  });

  return app;
}
