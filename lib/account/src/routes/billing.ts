import { Hono } from "hono";
import type postgres from "postgres";
import type Stripe from "stripe";
import { requireAdmin, requireOwnerOrAdmin } from "../middleware/auth.js";
import { ensureStripeCustomer, getEffectiveBalance, sendMeterEvent, createCreditGrant } from "../lib/billing.js";
import { getSpecialistById } from "../lib/specialists.js";

export interface BillingRouteDeps {
  db: postgres.Sql;
  stripe: Stripe;
  stripePriceId: string;
  stripeMeterId: string;
}

export function createBillingRoutes(deps: BillingRouteDeps): Hono {
  const { db, stripe, stripePriceId, stripeMeterId } = deps;
  const app = new Hono();

  // Ensure Stripe customer for specialist (admin only)
  app.post("/api/billing/ensure-customer", requireAdmin, async (c) => {
    const body = await c.req.json<{ specialist_id: string; email: string }>();

    if (!body.specialist_id || !body.email) {
      return c.json({ error: "specialist_id and email are required" }, 400);
    }

    const stripeCustomerId = await ensureStripeCustomer(
      db, stripe, body.specialist_id, body.email, stripePriceId,
    );

    return c.json({ stripe_customer_id: stripeCustomerId });
  });

  // Get effective balance (owner or admin)
  app.get("/api/billing/balance/:id", requireOwnerOrAdmin, async (c) => {
    const specialistId = c.req.param("id");

    const specialist = await getSpecialistById(db, specialistId);
    if (!specialist) {
      return c.json({ error: "Specialist not found" }, 404);
    }

    if (!specialist.stripeCustomerId) {
      return c.json({ balance_cents: 0, usage_cents: 0 });
    }

    const { balanceCents, usageCents } = await getEffectiveBalance(
      stripe, specialist.stripeCustomerId, stripeMeterId,
    );

    return c.json({
      balance_cents: balanceCents,
      balance: `$${(balanceCents / 100).toFixed(2)}`,
      usage_cents: usageCents,
    });
  });

  // Send meter event (admin only)
  app.post("/api/billing/meter", requireAdmin, async (c) => {
    const body = await c.req.json<{
      stripe_customer_id: string;
      cost_mills: number;
      identifier: string;
    }>();

    if (!body.stripe_customer_id || !body.cost_mills || !body.identifier) {
      return c.json({ error: "stripe_customer_id, cost_mills, and identifier are required" }, 400);
    }

    await sendMeterEvent(stripe, body.stripe_customer_id, body.cost_mills, body.identifier);

    return c.json({ sent: true });
  });

  // Create credit grant (admin only)
  app.post("/api/billing/credit", requireAdmin, async (c) => {
    const body = await c.req.json<{
      stripe_customer_id: string;
      amount_cents: number;
      idempotency_key: string;
      category?: "paid" | "promotional";
    }>();

    if (!body.stripe_customer_id || !body.amount_cents || !body.idempotency_key) {
      return c.json({ error: "stripe_customer_id, amount_cents, and idempotency_key are required" }, 400);
    }

    await createCreditGrant(
      stripe,
      body.stripe_customer_id,
      body.amount_cents,
      body.idempotency_key,
      body.category ?? "paid",
    );

    return c.json({ granted: true });
  });

  return app;
}
