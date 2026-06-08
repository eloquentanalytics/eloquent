import { Hono } from "hono";
import type postgres from "postgres";
import type Stripe from "stripe";
import type { Logger } from "eloquentsurfaces";
import { createCreditGrant } from "../lib/billing.js";

export interface WebhookRouteDeps {
  db: postgres.Sql;
  stripe: Stripe;
  stripeWebhookSecret: string;
  serviceFeeRate: number;
  /**
   * Shared structured logger. The route emits one log line per meaningful
   * webhook transition (signature failure, received, duplicate, unpaid
   * skipped, missing customer, credit granted, dispatch failure). Tests
   * inject a recording stub; production wires the same pino instance
   * created in `app.ts`. See SPEC §11.
   */
  logger: Logger;
}

export function createWebhookRoutes(deps: WebhookRouteDeps): Hono {
  const { db, stripe, stripeWebhookSecret, serviceFeeRate, logger: log } = deps;
  const app = new Hono();

  app.post("/api/webhooks/stripe", async (c) => {
    const sig = c.req.header("stripe-signature");
    if (!sig) return c.json({ error: "Missing stripe-signature header" }, 400);

    const rawBody = await c.req.text();

    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(rawBody, sig, stripeWebhookSecret);
    } catch (err) {
      // First 8 chars of the Stripe-Signature header are enough to correlate
      // a forensics-grade trace without spilling the full HMAC. The raw body
      // is never logged — it may contain PII (customer email, address, etc.).
      log.warn({ err, sig_prefix: sig.slice(0, 8) }, "stripe_webhook_signature_invalid");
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
        // Stripe retries are normal — info, not warn/error.
        log.info(
          { event_id: event.id, event_type: event.type },
          "stripe_webhook_duplicate",
        );
        return c.json({ received: true });
      }
      throw err;
    }

    // Past the dedupe insert: this is the canonical "we accepted a fresh
    // webhook" event. Emit before dispatch so the log line shows up even if
    // the per-event handler throws.
    log.info(
      { event_id: event.id, event_type: event.type },
      "stripe_webhook_received",
    );

    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object;

        if (session.payment_status !== "paid") {
          log.info(
            { event_id: event.id, session_id: session.id, payment_status: session.payment_status },
            "stripe_webhook_unpaid_skipped",
          );
          break;
        }

        const customerId = session.customer as string | null;
        if (!customerId) {
          log.warn(
            { event_id: event.id, session_id: session.id, customer_id: null },
            "stripe_webhook_customer_missing",
          );
          break;
        }

        // The specialist lookup and credit grant are both side-effecting work
        // gated by the dedupe INSERT above. If either step fails for a
        // non-idempotency reason (DB blip on the lookup, sign mismatch on the
        // grant, etc.) we must roll back the `processed_events` row so the
        // Stripe retry can re-run the full code path. Without this, a transient
        // SELECT failure leaves the dedupe row committed, the retry 23505s,
        // and the grant is silently dropped (F9-bis).
        try {
          const [specialist] = await db`
            SELECT id FROM specialists WHERE stripe_customer_id = ${customerId} LIMIT 1
          `;
          if (!specialist) {
            log.warn(
              { event_id: event.id, customer_id: customerId },
              "stripe_webhook_customer_missing",
            );
            break;
          }
          const specialistId = specialist.id as string;

          const amountTotal = session.amount_total ?? 0;
          const creditAmountCents = Math.round(amountTotal / (1 + serviceFeeRate));

          if (creditAmountCents > 0) {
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
            // The operator-facing "money moved" line. Amounts stay in minor
            // units (cents) so downstream queries don't have to deal with
            // float rounding; currency is logged separately when we have it.
            log.info(
              {
                event_id: event.id,
                customer_id: customerId,
                specialist_id: specialistId,
                amount_minor_units: creditAmountCents,
                currency: session.currency ?? "usd",
              },
              "stripe_credit_granted",
            );
          }
        } catch (err) {
          log.error(
            { err, event_id: event.id, event_type: event.type },
            "stripe_webhook_dispatch_failed",
          );
          await db`DELETE FROM processed_events WHERE event_id = ${event.id}`;
          return c.json({ error: "Credit grant failed" }, 500);
        }
        break;
      }
      default:
        log.info(
          { event_id: event.id, event_type: event.type },
          "stripe_webhook_unhandled",
        );
    }

    return c.json({ received: true });
  });

  return app;
}
