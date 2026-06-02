import Stripe from "stripe";
import { config } from "../config.js";
import { db, users } from "../db.js";
import { eq } from "drizzle-orm";

const stripe = new Stripe(config.STRIPE_SECRET_KEY, {
  apiVersion: "2025-02-24.acacia" as Stripe.LatestApiVersion,
});

export { stripe };

/**
 * Ensure a Stripe Customer + metered Subscription exist for the user.
 * Creates them if missing, and updates the users row.
 */
export async function ensureStripeCustomer(userId: string, email: string): Promise<string> {
  // Check if user already has a Stripe customer
  const [user] = await db
    .select({ stripeCustomerId: users.stripeCustomerId, stripeSubscriptionId: users.stripeSubscriptionId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (user?.stripeCustomerId && user?.stripeSubscriptionId) {
    return user.stripeCustomerId;
  }

  let customerId = user?.stripeCustomerId;

  // Create Stripe Customer if needed
  if (!customerId) {
    const customer = await stripe.customers.create(
      {
        email,
        metadata: { user_id: userId },
      },
      { idempotencyKey: `ep-customer-${userId}` },
    );
    customerId = customer.id;
  }

  // Create metered Subscription if needed
  let subscriptionId = user?.stripeSubscriptionId;
  if (!subscriptionId) {
    const subscription = await stripe.subscriptions.create(
      {
        customer: customerId,
        items: [{ price: config.STRIPE_PRICE_ID }],
      },
      { idempotencyKey: `ep-subscription-${customerId}` },
    );
    subscriptionId = subscription.id;
  }

  // Update user row
  await db
    .update(users)
    .set({
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));

  return customerId;
}

/**
 * Get the effective balance (credit balance minus in-flight usage).
 */
export async function getEffectiveBalance(stripeCustomerId: string): Promise<{
  balance_cents: number;
  usage_cents: number;
}> {
  // Get credit balance summary
  const balanceSummary = await stripe.billing.creditBalanceSummary.retrieve({
    customer: stripeCustomerId,
    filter: {
      type: "applicability_scope",
      applicability_scope: { price_type: "metered" },
    },
  });

  const availableCents = Math.abs(
    balanceSummary.balances?.[0]?.available_balance?.monetary?.value ?? 0
  );

  // Get current-period meter usage
  let currentPeriodMills = 0;
  try {
    const meterSummaries = await stripe.billing.meters.listEventSummaries(
      config.STRIPE_METER_ID,
      {
        customer: stripeCustomerId,
        start_time: Math.floor(Date.now() / 1000) - 30 * 24 * 60 * 60, // 30 days ago
        end_time: Math.floor(Date.now() / 1000),
      }
    );
    for (const summary of meterSummaries.data) {
      currentPeriodMills += summary.aggregated_value;
    }
  } catch {
    // If meter lookup fails, proceed with 0 usage
  }

  const usageCents = Math.ceil(currentPeriodMills / 10);

  return {
    balance_cents: availableCents,
    usage_cents: usageCents,
  };
}

/**
 * Send a Stripe Meter Event for usage billing.
 */
export async function sendMeterEvent(
  stripeCustomerId: string,
  costMills: number,
  identifier: string
): Promise<void> {
  await stripe.billing.meterEvents.create({
    event_name: "eloquent_usage",
    payload: {
      stripe_customer_id: stripeCustomerId,
      cost_mills: String(costMills),
    },
    identifier,
  });
}

/**
 * Create a Stripe Billing Credit Grant (idempotent on checkoutSessionId).
 *
 * @param category - "paid" for deposits (default), "promotional" for welcome credits
 *   (see free_trial_credits_surface → src/routes/auth.ts welcome grant)
 */
export async function createCreditGrant(
  stripeCustomerId: string,
  amountCents: number,
  checkoutSessionId: string,
  category: "paid" | "promotional" = "paid",
): Promise<void> {
  // Check idempotency — see if grant already exists for this checkout session
  const existing = await stripe.billing.creditGrants.list({
    customer: stripeCustomerId,
  });
  const alreadyExists = existing.data.some(
    (grant) => grant.metadata?.checkout_session_id === checkoutSessionId
  );
  if (alreadyExists) {
    return; // Already processed
  }

  await stripe.billing.creditGrants.create({
    customer: stripeCustomerId,
    category,
    amount: {
      type: "monetary",
      monetary: {
        value: amountCents,
        currency: "usd",
      },
    },
    applicability_config: {
      scope: {
        price_type: "metered",
      },
    },
    metadata: {
      checkout_session_id: checkoutSessionId,
    },
  });
}
