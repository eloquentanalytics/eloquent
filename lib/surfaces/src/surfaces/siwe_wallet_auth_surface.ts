/**
 * siwe_wallet_auth_surface — Sign-In with Ethereum wallet auth
 *
 * Thin dispatcher. The surface forwards each of its four routes to a matching
 * wallet_* tool on the host backend and renders the handler's result. The
 * library does NOT validate addresses, produce the EIP-4361 challenge nonce,
 * verify signatures, look up keys, or rotate them — those responsibilities
 * live on the host handlers (`wallet_challenge`, `wallet_verify`,
 * `wallet_revoke_key`, `wallet_rotate_key`) so the wallet/identity integration
 * is owned where the database, key store, and SIWE crypto already live. The
 * surface only declares the routing contract and OpenAPI shape.
 *
 * Handler response contract — each handler may return either:
 *   1. A plain object/value — surface renders it as `200 application/json`.
 *   2. An envelope `{ status?, body?, headers? }` — surface uses `status`
 *      (defaulting to 200), sets each `headers` pair via `ctx.setHeader`, and
 *      JSONs `body`. This is how the surface preserves precise SIWE error
 *      codes: HTTP 400 for malformed input, HTTP 401 for invalid/expired
 *      signatures, HTTP 404 for missing keys or wallets.
 *
 * Envelope detection is an explicit allowlist: a value is treated as an
 * envelope only when it is a non-empty plain object whose keys are a subset
 * of `{status, body, headers}`. Anything else — including a domain object
 * that incidentally has a `body` field — is rendered as a plain 200 JSON body.
 *
 * Standards implemented:
 *   - SIWE / EIP-4361 Sign-In with Ethereum
 *     https://eips.ethereum.org/EIPS/eip-4361
 *   - EIP-4361 Sign-In with Ethereum
 *     https://login.xyz/
 *
 * Artifacts:
 *   GET  /api/wallet/challenge  → wallet_challenge
 *   POST /api/wallet/verify     → wallet_verify
 *   POST /api/wallet/revoke-key → wallet_revoke_key
 *   POST /api/wallet/rotate-key → wallet_rotate_key
 */

import type { SurfaceRegistration } from "../types.js";

// Envelope detection: an explicit allowlist. The handler opts into the
// envelope contract by returning ONLY keys from this set. A domain object that
// happens to have a `body` field but also other keys is treated as a plain
// 200 JSON body.
const ENVELOPE_KEYS = new Set(["status", "body", "headers"]);

function isEnvelope(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value as Record<string, unknown>);
  if (keys.length === 0) return false;
  return keys.every((k) => ENVELOPE_KEYS.has(k));
}

// Hono adapter context surface used by respond(). We intentionally type as
// `any` here — the SurfaceRouter handler signature passes the framework-neutral
// RequestContext, and we want this helper to stay framework-agnostic without
// pulling RequestContext into the dispatcher seam.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function respond(ctx: any, result: unknown): Response {
  if (isEnvelope(result)) {
    const env = result as {
      status?: number;
      body?: unknown;
      headers?: Record<string, string>;
    };
    for (const [k, v] of Object.entries(env.headers ?? {})) ctx.setHeader(k, v);
    return ctx.json(env.body ?? null, env.status ?? 200);
  }
  return ctx.json(result);
}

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
  tools: ["wallet_challenge", "wallet_verify", "wallet_revoke_key", "wallet_rotate_key"],
  mount(router) {
    // GET /api/wallet/challenge — dispatch wallet_challenge with the address
    // query parameter. The handler owns address validation and nonce
    // generation; envelope `{status: 400}` surfaces malformed input.
    router.get("/api/wallet/challenge", async (ctx) => {
      const { result } = await ctx.dispatch({
        tool: "wallet_challenge",
        args: { address: ctx.query("address") ?? "" },
        surface_id: "siwe_wallet_auth_surface",
        principal: ctx.principal,
        request_id: ctx.get<string>("requestId") ?? "",
      });
      return respond(ctx, result);
    });

    // POST /api/wallet/verify — dispatch wallet_verify with the request body
    // verbatim. The handler owns signature recovery, nonce check, and user
    // upsert; envelope `{status: 400|401}` surfaces malformed input or invalid
    // signatures.
    router.post("/api/wallet/verify", async (ctx) => {
      const body = await ctx.jsonBody<Record<string, unknown>>().catch(() => ({}));
      const { result } = await ctx.dispatch({
        tool: "wallet_verify",
        args: body,
        surface_id: "siwe_wallet_auth_surface",
        principal: ctx.principal,
        request_id: ctx.get<string>("requestId") ?? "",
      });
      return respond(ctx, result);
    });

    // POST /api/wallet/revoke-key — dispatch wallet_revoke_key with the
    // request body verbatim. The handler owns signature verification and key
    // lookup; envelope `{status: 400|401|404}` surfaces malformed input,
    // invalid signatures, or missing keys.
    router.post("/api/wallet/revoke-key", async (ctx) => {
      const body = await ctx.jsonBody<Record<string, unknown>>().catch(() => ({}));
      const { result } = await ctx.dispatch({
        tool: "wallet_revoke_key",
        args: body,
        surface_id: "siwe_wallet_auth_surface",
        principal: ctx.principal,
        request_id: ctx.get<string>("requestId") ?? "",
      });
      return respond(ctx, result);
    });

    // POST /api/wallet/rotate-key — dispatch wallet_rotate_key with the
    // request body verbatim. The handler owns signature verification and key
    // rotation; envelope `{status: 400|401|404}` surfaces malformed input,
    // invalid signatures, or missing wallets.
    router.post("/api/wallet/rotate-key", async (ctx) => {
      const body = await ctx.jsonBody<Record<string, unknown>>().catch(() => ({}));
      const { result } = await ctx.dispatch({
        tool: "wallet_rotate_key",
        args: body,
        surface_id: "siwe_wallet_auth_surface",
        principal: ctx.principal,
        request_id: ctx.get<string>("requestId") ?? "",
      });
      return respond(ctx, result);
    });
  },
};
