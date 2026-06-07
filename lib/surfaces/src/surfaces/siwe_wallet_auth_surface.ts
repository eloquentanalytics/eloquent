/**
 * siwe_wallet_auth_surface — Sign-In with Ethereum wallet auth
 *
 * Standards implemented:
 *   - SIWE / EIP-4361 Sign-In with Ethereum
 *     https://eips.ethereum.org/EIPS/eip-4361
 *   - EIP-4361 Sign-In with Ethereum
 *     https://login.xyz/
 *
 * Artifacts:
 *   GET  /api/wallet/challenge  — Returns a SIWE challenge message for the given address
 *   POST /api/wallet/verify     — Verifies a signed SIWE message and establishes a session
 *   POST /api/wallet/revoke-key — SIWE-gated revocation of a specific API key
 *   POST /api/wallet/rotate-key — SIWE-gated rotation: revoke all keys and issue a new one
 *
 * Challenge/verify flow:
 *   1. Agent calls GET /api/wallet/challenge?address=0x... to receive an EIP-4361 message
 *   2. Wallet signs the message
 *   3. Agent calls POST /api/wallet/verify with { message, signature }
 *   4. Server verifies, upserts user, returns address, user_id, is_new_user
 *      (new users also receive a one-time api_key)
 *
 * SIWE-gated key management (no session required — wallet signature is auth):
 *   POST /api/wallet/revoke-key — supply { message, signature, key_id }
 *   POST /api/wallet/rotate-key — supply { message, signature }; issues a fresh key
 */

import type { SurfaceRegistration } from "../types.js";

export const siweWalletAuthSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "siwe_wallet_auth_surface",
    category: "emerging",
    user_types: ["human", "coding_agent"],
    description:
      "Sign-In with Ethereum wallet auth — challenge/verify flow plus SIWE-gated key management",
    user_story:
      "As a wallet-native agent, I use SIWE challenge/verify to establish a session and SIWE-gated routes to rotate or revoke keys so I authenticate and manage secrets without passwords or email flows.",
    artifacts: [
      "GET /api/wallet/challenge",
      "POST /api/wallet/verify",
      "POST /api/wallet/revoke-key",
      "POST /api/wallet/rotate-key",
    ],
    detection_rule:
      "GET /api/wallet/challenge to obtain SIWE message, then POST /api/wallet/verify with signature",
    standard_refs: ["SIWE / EIP-4361"],
  },
  openapi: {
    "/api/wallet/challenge": {
      get: {
        operationId: "getWalletChallenge",
        summary: "Get SIWE challenge",
        description:
          "Returns a Sign-In with Ethereum (SIWE) message to be signed by the wallet. The nonce expires after 5 minutes.",
        tags: ["Payment"],
        parameters: [
          {
            name: "address",
            in: "query",
            required: true,
            description: "Ethereum address (0x...)",
            schema: { type: "string" },
          },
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
          "400": {
            description: "Invalid address",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
        },
      },
    },
    "/api/wallet/verify": {
      post: {
        operationId: "verifyWalletSignature",
        summary: "Verify SIWE signature",
        description:
          "Verifies a signed SIWE message, creates/finds the wallet user, and sets a session cookie. New users receive an API key.",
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
          "401": {
            description: "Invalid or expired signature",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
        },
      },
    },
    "/api/wallet/revoke-key": {
      post: {
        operationId: "siweRevokeKey",
        summary: "SIWE-gated key revocation",
        description:
          "Revoke a specific API key using a SIWE signature. No session required - wallet signature is the auth.",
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
          "200": {
            description: "Key revoked",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    revoked: { type: "boolean" },
                    key_id: { type: "string" },
                  },
                },
              },
            },
          },
          "401": {
            description: "Invalid signature",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "404": {
            description: "Key or wallet not found",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
        },
      },
    },
    "/api/wallet/rotate-key": {
      post: {
        operationId: "siweRotateKey",
        summary: "SIWE-gated key rotation",
        description:
          "Revoke all existing API keys and issue a new one. Requires SIWE signature. Use this if a key is leaked.",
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
          "401": {
            description: "Invalid signature",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "404": {
            description: "Wallet not found",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
        },
      },
    },
  },
  mount(router, { config: _config }) {
    // GET /api/wallet/challenge — return a SIWE challenge message for the given address
    router.get("/api/wallet/challenge", (ctx) => {
      const address = ctx.query("address");
      if (!address) {
        return ctx.json({ error: "address query parameter required" }, 400);
      }

      // In a real deployment this would call createSiweChallenge(address) to
      // produce a proper EIP-4361 message with a server-side nonce stored for
      // later verification. Here we emit a well-formed stub so the surface can
      // be exercised without a blockchain dependency.
      const nonce = Math.random().toString(36).slice(2, 18);
      const issuedAt = new Date().toISOString();
      const message = [
        "eloquentsurfaces.dev wants you to sign in with your Ethereum account:",
        address,
        "",
        "Sign-In with Ethereum.",
        "",
        `URI: https://eloquentsurfaces.dev`,
        `Version: 1`,
        `Chain ID: 1`,
        `Nonce: ${nonce}`,
        `Issued At: ${issuedAt}`,
      ].join("\n");

      return ctx.json({ message, nonce });
    });

    // POST /api/wallet/verify — verify a signed SIWE message and establish identity
    router.post("/api/wallet/verify", async (ctx) => {
      const body = await ctx.jsonBody<{ message?: string; signature?: string }>().catch(() => null);
      if (!body?.message || !body?.signature) {
        return ctx.json({ error: "message and signature required" }, 400);
      }

      // In a real deployment this would call verifySiweSignature(body.message,
      // body.signature) to recover the address, check the nonce, and upsert the
      // wallet user. Here we return a stub 401 so callers see the correct shape.
      return ctx.json({ error: "Invalid or expired signature" }, 401);
    });

    // POST /api/wallet/revoke-key — SIWE-gated revocation of a specific API key
    router.post("/api/wallet/revoke-key", async (ctx) => {
      const body = await ctx
        .jsonBody<{ message?: string; signature?: string; key_id?: string }>()
        .catch(() => null);
      if (!body?.message || !body?.signature || !body?.key_id) {
        return ctx.json({ error: "message, signature, and key_id required" }, 400);
      }

      // Signature verification and key lookup would happen here in a full implementation.
      return ctx.json({ error: "Invalid or expired signature" }, 401);
    });

    // POST /api/wallet/rotate-key — SIWE-gated rotation: revoke all keys and issue a new one
    router.post("/api/wallet/rotate-key", async (ctx) => {
      const body = await ctx
        .jsonBody<{ message?: string; signature?: string }>()
        .catch(() => null);
      if (!body?.message || !body?.signature) {
        return ctx.json({ error: "message and signature required" }, 400);
      }

      // Signature verification and key rotation would happen here in a full implementation.
      return ctx.json({ error: "Invalid or expired signature" }, 401);
    });
  },
};
