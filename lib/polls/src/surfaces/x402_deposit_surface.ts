import { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { nanoid } from "nanoid";
import { createPaymentRequirements, decodePaymentHeader, verifyPayment } from "../lib/x402.js";
import { ensureWalletUser } from "../lib/wallet-user.js";
import { ensureStripeCustomer, createCreditGrant } from "../lib/stripe.js";
import { db, processedDeposits } from "../db.js";
import { createRateLimiter, getClientIp } from "../middleware/rate-limit.js";

const deposit = new Hono();

deposit.post("/api/deposit", async (c) => {
  const body = await c.req.json().catch(() => null);
  const amountUsd = body?.amount_usd;

  if (typeof amountUsd !== "number" || amountUsd < 1 || amountUsd > 1000) {
    return c.json({ error: "amount_usd required (1-1000)" }, 400);
  }

  const depositId = `dep_${nanoid(16)}`;
  const requirements = createPaymentRequirements(amountUsd, depositId);

  // If no X-Payment header, return 402 with payment requirements
  const xPayment = c.req.header("X-Payment");
  if (!xPayment) {
    return c.json(
      {
        error: "Payment required",
        payment_requirements: requirements,
        deposit_id: depositId,
      },
      402,
    );
  }

  // Decode and verify the payment
  const paymentPayload = decodePaymentHeader(xPayment);
  if (!paymentPayload) {
    return c.json({ error: "Invalid X-Payment header" }, 400);
  }

  const verification = await verifyPayment(paymentPayload, requirements);
  if (!verification) {
    return c.json({ error: "Payment verification failed" }, 402);
  }

  // Upsert wallet user from payer address
  const walletUser = await ensureWalletUser(verification.payer);

  // Idempotency guard: reject replayed transaction hashes (DB unique constraint)
  try {
    await db.insert(processedDeposits).values({
      txHash: verification.txHash,
      depositId,
      payerAddress: verification.payer,
      amountUsd: String(amountUsd),
      userId: walletUser.userId,
    });
  } catch (err: unknown) {
    if (typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "23505") {
      return c.json({ error: "Transaction already processed", tx_hash: verification.txHash }, 409);
    }
    throw err;
  }

  // Create Stripe customer and credit grant
  const stripeCustomerId = await ensureStripeCustomer(walletUser.userId, walletUser.email);
  const amountCents = Math.round(amountUsd * 100);
  await createCreditGrant(stripeCustomerId, amountCents, verification.txHash);

  return c.json({
    deposit_id: depositId,
    amount_usd: amountUsd,
    amount_cents: amountCents,
    tx_hash: verification.txHash,
    payer: verification.payer,
    user_id: walletUser.userId,
    is_new_user: walletUser.isNewUser,
    ...(walletUser.apiKey
      ? { api_key: walletUser.apiKey, api_key_warning: "Store this key securely. It will not be shown again." }
      : {}),
  });
});

registerSurface({
  metadata: {
    pattern_id: "x402_deposit_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "x402 USDC deposit — agents pay on-chain via HTTP 402 protocol to fund accounts",
    user_story:
      "As an on-chain agent, I drive the POST /api/deposit 402 handshake with X-Payment so I fund USDC programmatically without Stripe, because my treasury and policy are wallet-native.",
    artifacts: ["POST /api/deposit"],
    detection_rule: "POST request to /api/deposit with amount_usd; 402 response triggers X-Payment flow",
  },
  openapi: {
    "/api/deposit": {
      post: {
        operationId: "createDeposit",
        summary: "Deposit via x402 (USDC)",
        description: "Deposit funds using on-chain USDC via x402 protocol. First call without X-Payment header to get payment requirements (402 response). Second call with X-Payment header containing the signed payment proof.",
        tags: ["Payment"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["amount_usd"],
                properties: {
                  amount_usd: { type: "number", minimum: 1, maximum: 1000, description: "Amount in USD to deposit" },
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
            description: "Payment required (return payment requirements on first call, or verification failed)",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
  mount(app: Hono) {
    const depositRateLimit = createRateLimiter("deposit-surface", 60_000, 5, (c) => getClientIp(c));
    app.use("/api/deposit", depositRateLimit);
    app.route("/", deposit);
  },
});

export { deposit };
