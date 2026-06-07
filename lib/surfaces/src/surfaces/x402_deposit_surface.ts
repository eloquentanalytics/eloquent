/**
 * x402_deposit_surface
 *
 * Thin dispatcher. The surface forwards the request body — merged with the
 * `X-Payment` header value as `x_payment_header` — to the host's
 * `create_credit_grant` tool and returns the handler's result verbatim. The
 * library does NOT validate `amount_usd`, generate the 402 challenge, verify
 * the X-Payment proof, or enforce idempotency; those responsibilities live on
 * the host handler so the on-chain integration (network, asset, payee,
 * verifier, ledger) is owned where the credentials and chain access already
 * are. The surface only declares the routing contract and OpenAPI shape.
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
 *   POST /api/deposit  — dispatch to create_credit_grant; host owns the 402 handshake
 */

import type { SurfaceRegistration } from "../types.js";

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
  tools: ["create_credit_grant"],
  mount(router) {
    router.post("/api/deposit", async (ctx) => {
      const body = await ctx.jsonBody<Record<string, unknown>>().catch(() => ({}));
      const xPayment = ctx.header("X-Payment");
      const { result } = await ctx.dispatch({
        tool: "create_credit_grant",
        args: { ...body, x_payment_header: xPayment ?? null },
        surface_id: "x402_deposit_surface",
        principal: ctx.principal,
        request_id: ctx.get<string>("requestId") ?? "",
      });
      return ctx.json(result);
    });
  },
};
