import { Hono } from "hono";
import { config } from "../config.js";
import { eq } from "drizzle-orm";
import { db, processedEvents } from "../db.js";
import { stripe, createCreditGrant } from "../lib/stripe.js";

const webhooks = new Hono();

webhooks.post("/api/webhooks/stripe", async (c) => {
  const sig = c.req.header("stripe-signature");
  if (!sig) {
    return c.json({ error: "Missing stripe-signature header" }, 400);
  }

  const rawBody = await c.req.text();

  let event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, sig, config.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error("Webhook signature verification failed:", err);
    return c.json({ error: "Invalid signature" }, 400);
  }

  // Idempotency guard: attempt to record event before processing
  try {
    await db.insert(processedEvents).values({ eventId: event.id, eventType: event.type });
  } catch (err: unknown) {
    // Unique constraint violation (Postgres error code 23505) → already processed
    if (typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "23505") {
      console.log(`Duplicate webhook event skipped: ${event.id}`);
      return c.json({ received: true });
    }
    throw err;
  }

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;

      // Verify payment actually settled before granting credits
      if (session.payment_status !== "paid") {
        console.log(`Skipping unpaid session: ${session.id} (status: ${session.payment_status})`);
        break;
      }

      const customerId = session.customer as string;
      const amountTotal = session.amount_total ?? 0;

      // Derive credit from what was actually paid (source of truth), not metadata.
      // Use Math.round to match the rounding in checkout.ts: gross = Math.round(cents * (1 + rate))
      const creditAmountCents = Math.round(amountTotal / (1 + config.SERVICE_FEE_RATE));

      // Audit: log if metadata diverges from derived amount
      const metadataCents = parseInt(session.metadata?.credit_amount_cents || "0", 10);
      if (metadataCents > 0 && Math.abs(metadataCents - creditAmountCents) > 1) {
        console.warn(`Metadata/derived mismatch: metadata=${metadataCents}, derived=${creditAmountCents}, session=${session.id}`);
      }

      if (creditAmountCents > 0 && customerId) {
        try {
          await createCreditGrant(customerId, creditAmountCents, session.id);
          console.log(`Credit grant created: ${creditAmountCents} cents for ${customerId}`);
        } catch (err) {
          console.error("Failed to create credit grant:", err);
          await db.delete(processedEvents).where(eq(processedEvents.eventId, event.id));
          return c.json({ error: "Credit grant failed" }, 500);
        }
      }
      break;
    }
    default:
      // Unhandled event type — log and acknowledge
      console.log(`Unhandled webhook event: ${event.type}`);
  }

  return c.json({ received: true });
});

export { webhooks };
