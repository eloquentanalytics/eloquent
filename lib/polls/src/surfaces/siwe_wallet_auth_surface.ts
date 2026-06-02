import { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { db, users } from "../db.js";
import { eq } from "drizzle-orm";
import { createSiweChallenge, verifySiweSignature, normalizeAddress } from "../lib/siwe.js";
import { revokeApiKey, revokeAllApiKeys, createApiKey } from "../lib/api-keys.js";
import { ensureWalletUser } from "../lib/wallet-user.js";
import { sealSession, setSessionCookie } from "../lib/auth.js";
import type { SessionData } from "../lib/auth.js";
import { createRateLimiter, getClientIp } from "../middleware/rate-limit.js";

const wallet = new Hono();

// Get a SIWE challenge message for wallet auth
wallet.get("/api/wallet/challenge", async (c) => {
  const address = c.req.query("address");
  if (!address) {
    return c.json({ error: "address query parameter required" }, 400);
  }

  try {
    const { message, nonce } = await createSiweChallenge(address);
    return c.json({ message, nonce });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Invalid address" }, 400);
  }
});

// Verify SIWE signature, upsert wallet user, set session
wallet.post("/api/wallet/verify", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body?.message || !body?.signature) {
    return c.json({ error: "message and signature required" }, 400);
  }

  const address = await verifySiweSignature(body.message, body.signature);
  if (!address) {
    return c.json({ error: "Invalid or expired signature" }, 401);
  }

  const walletUser = await ensureWalletUser(address);

  // Get auth0UserId for session
  const [userRow] = await db
    .select({ auth0UserId: users.auth0UserId })
    .from(users)
    .where(eq(users.id, walletUser.userId))
    .limit(1);

  // Set session cookie
  const sessionData: SessionData = {
    userId: walletUser.userId,
    auth0UserId: userRow.auth0UserId,
    email: walletUser.email,
  };
  const sealed = await sealSession(sessionData);
  setSessionCookie(c, sealed);

  return c.json({
    address: normalizeAddress(address),
    user_id: walletUser.userId,
    is_new_user: walletUser.isNewUser,
    ...(walletUser.apiKey
      ? { api_key: walletUser.apiKey, api_key_warning: "Store this key securely. It will not be shown again." }
      : {}),
  });
});

// SIWE-gated key revocation (no session required — wallet signature is auth)
wallet.post("/api/wallet/revoke-key", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body?.message || !body?.signature || !body?.key_id) {
    return c.json({ error: "message, signature, and key_id required" }, 400);
  }

  const address = await verifySiweSignature(body.message, body.signature);
  if (!address) {
    return c.json({ error: "Invalid or expired signature" }, 401);
  }

  // Find user by wallet address
  const normalized = normalizeAddress(address);
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.walletAddress, normalized))
    .limit(1);

  if (!user) {
    return c.json({ error: "No account found for this wallet" }, 404);
  }

  const revoked = await revokeApiKey(body.key_id, user.id);
  if (!revoked) {
    return c.json({ error: "Key not found or already revoked" }, 404);
  }

  return c.json({ revoked: true, key_id: body.key_id });
});

// SIWE-gated key rotation: revoke all existing keys and issue a new one
wallet.post("/api/wallet/rotate-key", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body?.message || !body?.signature) {
    return c.json({ error: "message and signature required" }, 400);
  }

  const address = await verifySiweSignature(body.message, body.signature);
  if (!address) {
    return c.json({ error: "Invalid or expired signature" }, 401);
  }

  const normalized = normalizeAddress(address);
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.walletAddress, normalized))
    .limit(1);

  if (!user) {
    return c.json({ error: "No account found for this wallet" }, 404);
  }

  const revokedCount = await revokeAllApiKeys(user.id);
  const newKey = await createApiKey(user.id, "rotated");

  return c.json({
    revoked_count: revokedCount,
    api_key: newKey.plaintextKey,
    key_id: newKey.id,
    key_prefix: newKey.keyPrefix,
    warning: "Store this key securely. It will not be shown again.",
  });
});

registerSurface({
  metadata: {
    pattern_id: "siwe_wallet_auth_surface",
    category: "emerging",
    user_types: ["human", "coding_agent"],
    description: "Sign-In with Ethereum wallet auth — challenge/verify flow plus SIWE-gated key management",
    user_story:
      "As a wallet-native agent, I use SIWE challenge/verify to establish a session and SIWE-gated routes to rotate or revoke keys so I authenticate and manage secrets without passwords or email flows.",
    artifacts: ["GET /api/wallet/challenge", "POST /api/wallet/verify", "POST /api/wallet/revoke-key", "POST /api/wallet/rotate-key"],
    detection_rule: "GET /api/wallet/challenge to obtain SIWE message, then POST /api/wallet/verify with signature",
  },
  openapi: {
    "/api/wallet/challenge": {
      get: {
        operationId: "getWalletChallenge",
        summary: "Get SIWE challenge",
        description: "Returns a Sign-In with Ethereum (SIWE) message to be signed by the wallet. The nonce expires after 5 minutes.",
        tags: ["Payment"],
        parameters: [
          { name: "address", in: "query", required: true, description: "Ethereum address (0x...)", schema: { type: "string" } },
        ],
        responses: {
          "200": {
            description: "SIWE challenge message",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: { type: "string", description: "SIWE message to sign" },
                    nonce: { type: "string" },
                  },
                },
              },
            },
          },
          "400": { description: "Invalid address", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
    "/api/wallet/verify": {
      post: {
        operationId: "verifyWalletSignature",
        summary: "Verify SIWE signature",
        description: "Verifies a signed SIWE message, creates/finds the wallet user, and sets a session cookie. New users receive an API key.",
        tags: ["Payment"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["message", "signature"],
                properties: {
                  message: { type: "string", description: "The SIWE message that was signed" },
                  signature: { type: "string", description: "The wallet signature (0x...)" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Verification successful",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    address: { type: "string" },
                    user_id: { type: "string", format: "uuid" },
                    is_new_user: { type: "boolean" },
                    api_key: { type: "string", description: "Only present for new users" },
                  },
                },
              },
            },
          },
          "401": { description: "Invalid or expired signature", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
    "/api/wallet/revoke-key": {
      post: {
        operationId: "siweRevokeKey",
        summary: "SIWE-gated key revocation",
        description: "Revoke a specific API key using a SIWE signature. No session required - wallet signature is the auth.",
        tags: ["Payment"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["message", "signature", "key_id"],
                properties: {
                  message: { type: "string" },
                  signature: { type: "string" },
                  key_id: { type: "string", format: "uuid" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Key revoked", content: { "application/json": { schema: { type: "object", properties: { revoked: { type: "boolean" }, key_id: { type: "string" } } } } } },
          "401": { description: "Invalid signature", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          "404": { description: "Key or wallet not found", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
    "/api/wallet/rotate-key": {
      post: {
        operationId: "siweRotateKey",
        summary: "SIWE-gated key rotation",
        description: "Revoke all existing API keys and issue a new one. Requires SIWE signature. Use this if a key is leaked.",
        tags: ["Payment"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["message", "signature"],
                properties: {
                  message: { type: "string" },
                  signature: { type: "string" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Keys rotated",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    revoked_count: { type: "integer" },
                    api_key: { type: "string" },
                    key_id: { type: "string", format: "uuid" },
                    key_prefix: { type: "string" },
                    warning: { type: "string" },
                  },
                },
              },
            },
          },
          "401": { description: "Invalid signature", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          "404": { description: "Wallet not found", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
  },
  mount(app: Hono) {
    const walletRateLimit = createRateLimiter("wallet-surface", 60_000, 10, (c) => getClientIp(c));
    app.use("/api/wallet/*", walletRateLimit);
    app.route("/", wallet);
  },
});

export { wallet };
