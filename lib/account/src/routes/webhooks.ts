import { Hono } from "hono";
import type postgres from "postgres";
import type Stripe from "stripe";
import { createCreditGrant } from "../lib/billing.js";

export interface WebhookRouteDeps {
  db: postgres.Sql;
  stripe: Stripe;
  stripeWebhookSecret: string;
  serviceFeeRate: number;
}

export function createWebhookRoutes(deps: WebhookRouteDeps): Hono {
  const { db, stripe, stripeWebhookSecret, serviceFeeRate } = deps;
  const app = new Hono();

  app.post("/api/webhooks/stripe", async (c) => {
    const sig = c.req.header("stripe-signature");
    if (!sig) return c.json({ error: "Missing stripe-signature header" }, 400);

    const rawBody = await c.req.text();

    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(rawBody, sig, stripeWebhookSecret);
    } catch (err) {
      console.error("Webhook signature verification failed:", err);
      return c.json({ error: "Invalid signature" }, 400);
    }

    // Idempotency guard.
    try {
      await db`
        INSERT INTO processed_events (event_id, event_type)
        VALUES (${event.id}, ${event.type})
      `;
    } catch (err: unknown) {
      if (typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "23505") {
        console.log(`Duplicate webhook event skipped: ${event.id}`);
        return c.json({ received: true });
      }
      throw err;
    }

    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object;

        if (session.payment_status !== "paid") {
          console.log(`Skipping unpaid session: ${session.id} (status: ${session.payment_status})`);
          break;
        }

        const customerId = session.customer as string | null;
        if (!customerId) {
          console.log(`No customer on session: ${session.id}`);
          break;
        }

        const [specialist] = await db`
          SELECT id FROM specialists WHERE stripe_customer_id = ${customerId} LIMIT 1
        `;
        if (!specialist) {
          console.log(`Unrecognised Stripe customer in checkout: ${customerId}`);
          break;
        }
        const specialistId = specialist.id as string;

        const amountTotal = session.amount_total ?? 0;
        const creditAmountCents = Math.round(amountTotal / (1 + serviceFeeRate));

        if (creditAmountCents > 0) {
          try {
            const result = await createCreditGrant(db, {
              specialistId,
              amountCents: creditAmountCents,
              idempotencyKey: session.id,
              category: "paid",
              source: "checkout",
            });
            // Duplicate is fine — another delivery already applied the grant.
            if (!result.granted && result.reason !== "duplicate") {
              throw new Error(`createCreditGrant returned ${result.reason}`);
            }
            console.log(`Credit grant created: ${creditAmountCents} cents for specialist ${specialistId}`);
          } catch (err) {
            console.error("Failed to create credit grant:", err);
            await db`DELETE FROM processed_events WHERE event_id = ${event.id}`;
            return c.json({ error: "Credit grant failed" }, 500);
          }
        }
        break;
      }
      default:
        console.log(`Unhandled webhook event: ${event.type}`);
    }

    return c.json({ received: true });
  });

  return app;
}
