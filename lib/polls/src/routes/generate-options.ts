import { Hono } from "hono";
import { nanoid } from "nanoid";
import { requireAuth } from "../middleware/auth.js";
import { config } from "../config.js";
import {
  accountEnsureStripeCustomer,
  accountGetBalance,
  accountSendMeterEvent,
} from "../lib/account-client.js";
import { generateOptionsForQuestion } from "../lib/generate-options.js";

const generateOptions = new Hono();

generateOptions.post("/api/generate-options", requireAuth, async (c) => {
  const userId = c.get("userId");
  const user = c.get("user");
  const reqCtx = { requestId: c.get("requestId") };
  const t0 = Date.now();
  console.log("[generate-options] start userId:", userId?.slice(0, 8));

  const body = await c.req.json<{ question?: string }>();
  const question = body.question?.trim();

  if (!question || question.length < 10) {
    return c.json({ error: "question must be at least 10 characters" }, 400);
  }

  // Balance check (skip in test mode)
  let stripeCustomerId: string | null = null;
  if (!config.E2E_TEST_MODE) {
    try {
      const { stripe_customer_id } = await accountEnsureStripeCustomer(userId, user.email, reqCtx);
      stripeCustomerId = stripe_customer_id;
      const { balance_cents, usage_cents } = await accountGetBalance(userId, reqCtx);
      console.log("[generate-options] balance:", balance_cents, "usage:", usage_cents, "ms:", Date.now() - t0);
      const effectiveBalance = balance_cents - usage_cents;
      if (effectiveBalance <= 0) {
        return c.json({ error: "Insufficient balance. Please add funds." }, 402);
      }
    } catch (stripeErr) {
      console.error("[generate-options] Stripe check failed:", stripeErr);
      return c.json({ error: "Balance check failed. Please try again." }, 500);
    }
  }

  try {
    const result = await generateOptionsForQuestion(question);
    console.log("[generate-options] LLM done, options:", result.options.length, "ms:", Date.now() - t0);

    // Send Stripe meter event for cost tracking (fire-and-forget pattern)
    if (stripeCustomerId) {
      const costMills = Math.ceil(result.estimated_cost_usd * 10000);
      const meterIdentifier = `ep-gen-${nanoid()}`;
      try {
        await accountSendMeterEvent(stripeCustomerId, costMills, meterIdentifier, reqCtx);
      } catch (err) {
        console.error("[generate-options] Meter event failed:", err);
        // Non-fatal — reconciliation cron retries
      }
    }

    return c.json({
      options: result.options,
      estimated_cost_usd: result.estimated_cost_usd,
    });
  } catch (llmErr) {
    console.error("[generate-options] LLM call failed after", Date.now() - t0, "ms:", llmErr);
    return c.json({ error: "Option generation failed. Please try again." }, 500);
  }
});

export { generateOptions };
