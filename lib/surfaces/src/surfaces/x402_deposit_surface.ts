/**
 * x402_deposit_surface
 *
 * Thin dispatcher. The surface forwards the request body — merged with the
 * `X-Payment` header value as `x_payment_header` — to the host's
 * `process_x402_deposit` tool and renders the handler's result. The library
 * does NOT validate `amount_usd`, generate the 402 challenge, verify the
 * X-Payment proof, or enforce idempotency; those responsibilities live on the
 * host handler so the on-chain integration (network, asset, payee, verifier,
 * ledger) is owned where the credentials and chain access already are. The
 * surface only declares the routing contract and OpenAPI shape.
 *
 * Handler response contract — the handler may return either:
 *   1. A plain object/value — surface renders it as `200 application/json`.
 *   2. An envelope `{ status?, body?, headers? }` — surface uses `status`
 *      (defaulting to 200), sets each `headers` pair via `ctx.setHeader`, and
 *      JSONs `body`. This is the path the x402 protocol uses: HTTP 402 for the
 *      first-call paywall challenge, HTTP 200 with an `X-Payment-Response`
 *      header on successful settle, HTTP 502 when the facilitator fails.
 *
 * Envelope detection is an explicit allowlist: a value is treated as an
 * envelope only when it is a non-empty plain object whose keys are a subset
 * of `{status, body, headers}`. Anything else — including a domain object
 * that incidentally has a `body` field — is rendered as a plain 200 JSON body.
 *
 * Standards implemented:
 *   - x402 HTTP Payment Protocol (draft)
 *     https://x402.org
 *   - EIP-55 Mixed-case checksum address encoding
 *     https://eips.ethereum.org/EIPS/eip-55
 *   - ERC-20 USDC on Base
 *     https://www.circle.com/usdc
 *
 * Artifacts:
 *   POST /api/deposit  — dispatch to process_x402_deposit; host owns the 402 handshake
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

export const x402DepositSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "x402_deposit_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "x402 USDC deposit — agents pay on-chain via HTTP 402 protocol to fund accounts",
    user_story:
      "As an on-chain agent, I drive the POST /api/deposit 402 handshake with X-Payment so I fund USDC programmatically without Stripe, because my treasury and policy are wallet-native.",
    artifacts: ["POST /api/deposit"],
    detection_rule: "POST request to /api/deposit with amount_usd; 402 response triggers X-Payment flow",
    standard_refs: ["x402"],
  },
  openapi: {
    "/api/deposit": {
      post: {
        operationId: "createDeposit",
        summary: "Deposit via x402 (USDC)",
        description:
          "Deposit funds using on-chain USDC via x402 protocol. First call without X-Payment header to get payment requirements (402 response). Second call with X-Payment header containing the signed payment proof.",
        tags: ["Payment"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["amount_usd"],
                properties: {
                  amount_usd: {
                    type: "number",
                    minimum: 1,
                    maximum: 1000,
                    description: "Amount in USD to deposit",
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Deposit confirmed",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    deposit_id: { type: "string" },
                    amount_usd: { type: "number" },
                    amount_cents: { type: "integer" },
                    tx_hash: { type: "string" },
                    payer: { type: "string" },
                    user_id: { type: "string", format: "uuid" },
                    is_new_user: { type: "boolean" },
                    api_key: { type: "string", description: "Only present for new users" },
                  },
                },
              },
            },
          },
          "402": {
            description:
              "Payment required (returns payment requirements on first call, or verification failed on second)",
            content: { "application/json": { schema: { type: "object" } } },
          },
          "400": {
            description: "Invalid request body or malformed X-Payment header",
            content: { "application/json": { schema: { type: "object" } } },
          },
          "409": {
            description: "Transaction already processed (idempotency guard)",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
  tools: ["process_x402_deposit"],
  mount(router) {
    router.post("/api/deposit", async (ctx) => {
      const body = await ctx.jsonBody<Record<string, unknown>>().catch(() => ({}));
      const xPayment = ctx.header("X-Payment");
      const { result } = await ctx.dispatch({
        tool: "process_x402_deposit",
        args: { ...body, x_payment_header: xPayment ?? null },
        surface_id: "x402_deposit_surface",
        principal: ctx.principal,
        request_id: ctx.get<string>("requestId") ?? "",
      });

      // Envelope-aware: a handler can return { status, body, headers } to drive
      // x402's HTTP-402 paywall handshake. Anything else is rendered as 200 JSON.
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
    });
  },
};
