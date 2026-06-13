import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import type postgres from "postgres";
import {
  createApiKey,
  createServiceKey,
  revokeApiKey,
  revokeServiceKey,
  listApiKeys,
  listServiceKeys,
  touchLastUsed,
  validateApiKey,
} from "../lib/api-keys.js";

export interface KeyRouteDeps {
  db: postgres.Sql;
  requireOwner: MiddlewareHandler;
  /** Internal-call gate (SPEC §5.4) for the touch delegation route. */
  internalGate: MiddlewareHandler;
}

export function createKeyRoutes(deps: KeyRouteDeps): Hono {
  const { db, requireOwner, internalGate } = deps;
  const app = new Hono();

  // Issue a key for a specialist (owner only). SPEC §6.3.
  app.post("/api/specialists/:id/keys", requireOwner, async (c) => {
    const specialistId = c.req.param("id");
    const body = await c.req.json().catch(() => ({} as { label?: string; expires_in_seconds?: number }));
    const label = typeof body.label === "string" && body.label.trim()
      ? body.label.trim().slice(0, 64)
      : "";
    const expiresInSeconds = parseExpiresInSeconds(body.expires_in_seconds);
    if (expiresInSeconds === "BAD") {
      return c.json({ error: "expires_in_seconds must be >= 10" }, 400);
    }

    const result = await createApiKey(
      db,
      specialistId,
      label,
      expiresInSeconds ?? undefined,
      c.get("specialistId") ?? null,
    );

    return c.json({
      id: result.id,
      key: result.plaintextKey,
      key_prefix: result.keyPrefix,
      label: result.label,
      expires_at: result.expiresAt ? result.expiresAt.toISOString() : null,
      created_at: result.createdAt,
      warning: "Store this key securely. It will not be shown again.",
    }, 201);
  });

  // List a specialist's keys (owner only).
  app.get("/api/specialists/:id/keys", requireOwner, async (c) => {
    const specialistId = c.req.param("id");
    const keys = await listApiKeys(db, specialistId);
    return c.json(keys);
  });

  // Revoke a specialist's key (owner only).
  app.delete("/api/specialists/:id/keys/:keyId", requireOwner, async (c) => {
    const specialistId = c.req.param("id");
    const keyId = c.req.param("keyId");
    const revoked = await revokeApiKey(db, keyId, specialistId, c.get("specialistId") ?? null);
    if (!revoked) {
      return c.json({ error: "Key not found or already revoked" }, 404);
    }
    return c.json({ revoked: true });
  });

  // Issue a service key (authenticated + internal gate). SPEC §6.3, §16.2.
  // Gated behind internalGate so arbitrary authenticated callers cannot mint
  // service keys — only trusted internal services may do so.
  app.post("/api/keys", internalGate, async (c) => {
    const body = await c.req.json().catch(() => ({} as { label?: string; expires_in_seconds?: number }));
    const label = typeof body.label === "string" && body.label.trim()
      ? body.label.trim().slice(0, 64)
      : "";
    const expiresInSeconds = parseExpiresInSeconds(body.expires_in_seconds);
    if (expiresInSeconds === "BAD") {
      return c.json({ error: "expires_in_seconds must be >= 10" }, 400);
    }
    const result = await createServiceKey(db, label, expiresInSeconds ?? undefined);
    return c.json({
      id: result.id,
      key: result.plaintextKey,
      key_prefix: result.keyPrefix,
      label: result.label,
      expires_at: result.expiresAt ? result.expiresAt.toISOString() : null,
      created_at: result.createdAt,
      warning: "Store this key securely. It will not be shown again.",
    }, 201);
  });

  // List service keys (authenticated).
  app.get("/api/keys", async (c) => {
    const keys = await listServiceKeys(db);
    return c.json(keys);
  });

  // Validate a key and touch it in one call (authenticated + internal gate).
  // SPEC §6.3. The single service-to-service key-validation endpoint that
  // makes account the sole owner of API-key validation: siblings present a
  // plaintext bearer token and receive the verdict, instead of running their
  // own cross-schema SELECT on account.api_keys. A mutate tool — the on-hit
  // fire-and-forget last_used_at touch (§5.2 step 7) is a state effect.
  // Registered before the :id route so "lookup" is never captured as a key id.
  app.post("/api/keys/lookup", internalGate, async (c) => {
    const body = await c.req.json().catch(() => ({} as { key?: unknown }));
    if (typeof body.key !== "string" || body.key.length === 0) {
      return c.json({ error: "key is required" }, 400);
    }
    // §5.2 hot-path lookup + fire-and-forget touch, all owned by account.
    const result = await validateApiKey(db, body.key);
    if (!result) {
      // Single 404 collapses every rejection reason (§5.2). Distinguishable
      // from the caller's own auth failing (401 bearer / 403 internal gate),
      // which short-circuit before this body runs.
      return c.json({ valid: false }, 404);
    }
    return c.json({
      valid: true,
      specialistId: result.specialistId,
      email: result.email,
      isOwner: result.isOwner,
      keyId: result.keyId,
      keyPrefix: result.keyPrefix,
    });
  });

  // Touch a key's last_used_at by hash (authenticated + internal gate).
  // SPEC §6.3; delegation target for sibling services whose roles hold
  // SELECT-only on account.api_keys (decision 0001). Registered before
  // the :id route so "touch" is never captured as a key id.
  // Deprecated-pending-migration: collapses into /api/keys/lookup once
  // siblings adopt it (the validation hit performs the touch for them).
  app.post("/api/keys/touch", internalGate, async (c) => {
    const body = await c.req.json().catch(() => ({} as { key_hash?: unknown }));
    if (typeof body.key_hash !== "string" || body.key_hash.length === 0) {
      return c.json({ error: "key_hash is required" }, 400);
    }
    // Oblivious by design: unknown hashes still 200 so callers learn
    // nothing about key existence here.
    await touchLastUsed(db, body.key_hash);
    return c.json({ touched: true });
  });

  // Revoke a service key by id (authenticated). SPEC §6.3.
  app.delete("/api/keys/:id", async (c) => {
    const keyId = c.req.param("id");
    const revoked = await revokeServiceKey(db, keyId);
    if (!revoked) {
      return c.json({ error: "Key not found or already revoked" }, 404);
    }
    return c.json({ revoked: true });
  });

  return app;
}

function parseExpiresInSeconds(raw: unknown): number | null | "BAD" {
  if (raw == null) return null;
  if (typeof raw !== "number" || !Number.isInteger(raw)) return "BAD";
  if (raw < 10) return "BAD";
  return raw;
}
