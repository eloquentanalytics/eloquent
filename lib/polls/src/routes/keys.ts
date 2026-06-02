import { Hono } from "hono";
import { requireAuth } from "../middleware/auth.js";
import { keysRateLimit } from "../middleware/rate-limit.js";
import { createApiKey, revokeApiKey, listApiKeys } from "../lib/api-keys.js";

const keys = new Hono();

// List all API keys for the authenticated user
keys.get("/api/keys", requireAuth, keysRateLimit, async (c) => {
  const userId = c.get("userId");
  const keyList = await listApiKeys(userId);
  return c.json(keyList);
});

// Create a new API key (returns plaintext ONCE)
keys.post("/api/keys", requireAuth, keysRateLimit, async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json().catch(() => ({}));
  const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 64) : "default";

  const result = await createApiKey(userId, label);
  return c.json({
    id: result.id,
    key: result.plaintextKey,
    key_prefix: result.keyPrefix,
    label: result.label,
    created_at: result.createdAt,
    warning: "Store this key securely. It will not be shown again.",
  }, 201);
});

// Revoke an API key
keys.delete("/api/keys/:id", requireAuth, keysRateLimit, async (c) => {
  const userId = c.get("userId");
  const keyId = c.req.param("id");

  const revoked = await revokeApiKey(keyId, userId);
  if (!revoked) {
    return c.json({ error: "Key not found or already revoked" }, 404);
  }
  return c.json({ revoked: true });
});

export { keys };
