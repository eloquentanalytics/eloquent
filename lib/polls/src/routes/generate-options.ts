import { Hono } from "hono";
import { nanoid } from "nanoid";
import { requireAuth } from "../middleware/auth.js";
import { config } from "../config.js";
import { log } from "../lib/logger.js";
import {
  accountEnsureStripeCustomer,
  accountGetBalance,
  accountSendMeterEvent,
} from "../lib/account-client.js";
import { generateOptionsForQuestion } from "../lib/generate-options.js";

const generateOptions = new Hono();
const goLog = log.child({ route: "generate-options" });

generateOptions.post("/api/generate-options", requireAuth, async (c) => {
  const userId = c.get("userId");
  const user = c.get("user");
  const reqCtx = { requestId: c.get("requestId") };
  const t0 = Date.now();
  goLog.info({ specialist_id_prefix: userId?.slice(0, 8) }, "generate_options_started");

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
      goLog.info(
        { balance_cents, usage_cents, latency_ms: Date.now() - t0 },
        "generate_options_balance_checked",
      );
      const effectiveBalance = balance_cents - usage_cents;
      if (effectiveBalance <= 0) {
        return c.json({ error: "Insufficient balance. Please add funds." }, 402);
      }
    } catch (stripeErr) {
      goLog.error({ err: stripeErr }, "generate_options_balance_check_failed");
      return c.json({ error: "Balance check failed. Please try again." }, 500);
    }
  }

  try {
    const result = await generateOptionsForQuestion(question);
    goLog.info(
      { options_count: result.options.length, latency_ms: Date.now() - t0 },
      "generate_options_llm_done",
    );

    // Send Stripe meter event for cost tracking (fire-and-forget pattern)
    if (stripeCustomerId) {
      const costMills = Math.ceil(result.estimated_cost_usd * 10000);
      const meterIdentifier = `ep-gen-${nanoid()}`;
      try {
        await accountSendMeterEvent(stripeCustomerId, costMills, meterIdentifier, reqCtx);
      } catch (err) {
        goLog.error({ err, meter_identifier: meterIdentifier }, "generate_options_meter_event_failed");
        // Non-fatal — reconciliation cron retries
      }
    }

    return c.json({
      options: result.options,
      estimated_cost_usd: result.estimated_cost_usd,
    });
  } catch (llmErr) {
    goLog.error(
      { err: llmErr, latency_ms: Date.now() - t0 },
      "generate_options_llm_failed",
    );
    return c.json({ error: "Option generation failed. Please try again." }, 500);
  }
});

export { generateOptions };
