/**
 * x402_deposit_surface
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
 *   POST /api/deposit  — x402 USDC deposit via HTTP 402 two-step handshake
 *
 * Two-step x402 flow:
 *   1. Client POSTs with amount_usd only — server responds 402 with payment requirements
 *   2. Client POSTs again with X-Payment header containing the signed on-chain payment
 *      proof — server verifies and credits the account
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
  mount(router, { config }) {
    router.post("/api/deposit", async (ctx) => {
      const body = await ctx.jsonBody<Record<string, unknown>>().catch(() => null);
      const amountUsd = body?.amount_usd;

      if (typeof amountUsd !== "number" || amountUsd < 1 || amountUsd > 1000) {
        return ctx.json({ error: "amount_usd required (1-1000)" }, 400);
      }

      // If no X-Payment header, return 402 with payment requirements.
      // The host application is responsible for wiring the actual x402 payment
      // verification logic (createPaymentRequirements, decodePaymentHeader,
      // verifyPayment) against its own on-chain infrastructure.
      const xPayment = ctx.header("X-Payment");
      if (!xPayment) {
        return ctx.json(
          {
            error: "Payment required",
            payment_requirements: {
              scheme: "exact",
              network: "base",
              asset: "USDC",
              amount_usd: amountUsd,
              payee: config.baseUrl,
            },
          },
          402,
        );
      }

      // X-Payment header present but no backend handler to verify it.
      // Surfaces are declaration + routing layer; payment verification is
      // host-injected via the Backend at mount time.
      return ctx.json({ error: "Payment verification not configured" }, 501);
    });
  },
};
