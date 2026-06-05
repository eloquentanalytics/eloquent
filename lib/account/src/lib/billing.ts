import type postgres from "postgres";
import type Stripe from "stripe";

/**
 * Ensure a Stripe Customer + metered Subscription exist for the specialist.
 * Creates them if missing, and updates the specialist row.
 */
export async function ensureStripeCustomer(
  sql: postgres.Sql,
  stripe: Stripe,
  specialistId: string,
  email: string,
  stripePriceId: string,
): Promise<string> {
  const [specialist] = await sql`
    SELECT stripe_customer_id, stripe_subscription_id
    FROM specialists WHERE id = ${specialistId} LIMIT 1
  `;

  if (specialist?.stripe_customer_id && specialist?.stripe_subscription_id) {
    return specialist.stripe_customer_id as string;
  }

  let customerId = specialist?.stripe_customer_id as string | undefined;

  // Create Stripe Customer if needed
  if (!customerId) {
    const customer = await stripe.customers.create(
      { email, metadata: { specialist_id: specialistId } },
      { idempotencyKey: `eq-customer-${specialistId}` },
    );
    customerId = customer.id;
  }

  // Create metered Subscription if needed
  let subscriptionId = specialist?.stripe_subscription_id as string | undefined;
  if (!subscriptionId) {
    const subscription = await stripe.subscriptions.create(
      { customer: customerId, items: [{ price: stripePriceId }] },
      { idempotencyKey: `eq-subscription-${customerId}` },
    );
    subscriptionId = subscription.id;
  }

  await sql`
    UPDATE specialists
    SET stripe_customer_id = ${customerId},
        stripe_subscription_id = ${subscriptionId},
        updated_at = now()
    WHERE id = ${specialistId}
  `;

  return customerId;
}

/**
 * Get the effective balance (credit balance minus in-flight usage).
 */
export async function getEffectiveBalance(
  stripe: Stripe,
  stripeCustomerId: string,
  stripeMeterId: string,
): Promise<{ balanceCents: number; usageCents: number }> {
  const balanceSummary = await stripe.billing.creditBalanceSummary.retrieve({
    customer: stripeCustomerId,
    filter: {
      type: "applicability_scope",
      applicability_scope: { price_type: "metered" },
    },
  });

  const availableCents = Math.abs(
    balanceSummary.balances?.[0]?.available_balance?.monetary?.value ?? 0,
  );

  let currentPeriodMills = 0;
  try {
    const meterSummaries = await stripe.billing.meters.listEventSummaries(
      stripeMeterId,
      {
        customer: stripeCustomerId,
        start_time: Math.floor(Date.now() / 1000) - 30 * 24 * 60 * 60,
        end_time: Math.floor(Date.now() / 1000),
      },
    );
    for (const summary of meterSummaries.data) {
      currentPeriodMills += summary.aggregated_value;
    }
  } catch {
    // If meter lookup fails, proceed with 0 usage
  }

  const usageCents = Math.ceil(currentPeriodMills / 10);

  return { balanceCents: availableCents, usageCents };
}

/**
 * Send a Stripe Meter Event for usage billing.
 */
export async function sendMeterEvent(
  stripe: Stripe,
  stripeCustomerId: string,
  costMills: number,
  identifier: string,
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
 * Create a Stripe Billing Credit Grant.
 * @param category - "paid" for deposits, "promotional" for welcome credits
 */
export async function createCreditGrant(
  stripe: Stripe,
  stripeCustomerId: string,
  amountCents: number,
  idempotencyKey: string,
  category: "paid" | "promotional" = "paid",
): Promise<void> {
  // Idempotency check
  const existing = await stripe.billing.creditGrants.list({
    customer: stripeCustomerId,
  });
  const alreadyExists = existing.data.some(
    (grant) => grant.metadata?.checkout_session_id === idempotencyKey,
  );
  if (alreadyExists) return;

  await stripe.billing.creditGrants.create({
    customer: stripeCustomerId,
    category,
    amount: {
      type: "monetary",
      monetary: { value: amountCents, currency: "usd" },
    },
    applicability_config: {
      scope: { price_type: "metered" },
    },
    metadata: { checkout_session_id: idempotencyKey },
  });
}
