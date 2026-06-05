import { Hono } from "hono";
import type postgres from "postgres";
import { requireAdmin, requireOwnerOrAdmin } from "../middleware/auth.js";
import {
  upsertSpecialist,
  getSpecialistById,
  createWalletSpecialist,
  provisionSpecialist,
} from "../lib/specialists.js";
import { ensureStripeCustomer, createCreditGrant } from "../lib/billing.js";
import type Stripe from "stripe";

export interface SpecialistRouteDeps {
  db: postgres.Sql;
  stripe: Stripe;
  stripePriceId: string;
}

export function createSpecialistRoutes(deps: SpecialistRouteDeps): Hono {
  const { db, stripe, stripePriceId } = deps;
  const app = new Hono();

  // Upsert specialist (admin only)
  app.post("/api/specialists", requireAdmin, async (c) => {
    const body = await c.req.json<{ auth0_user_id: string; email: string }>();

    if (!body.auth0_user_id || !body.email) {
      return c.json({ error: "auth0_user_id and email are required" }, 400);
    }

    const { specialist, isNew } = await upsertSpecialist(db, {
      auth0UserId: body.auth0_user_id,
      email: body.email,
    });

    return c.json({ specialist, is_new: isNew }, isNew ? 201 : 200);
  });

  // Create wallet specialist (admin only)
  app.post("/api/specialists/wallet", requireAdmin, async (c) => {
    const body = await c.req.json<{ address: string }>();

    if (!body.address) {
      return c.json({ error: "address is required" }, 400);
    }

    const { specialist, apiKey } = await createWalletSpecialist(db, body.address);

    return c.json({
      specialist,
      api_key: apiKey,
      api_key_warning: "Store this key securely. It will not be shown again.",
    }, 201);
  });

  // Provision specialist (admin only)
  app.post("/api/specialists/provision", requireAdmin, async (c) => {
    const body = await c.req.json<{
      label: string;
      email: string;
      credit_cents?: number;
    }>();

    if (!body.label || typeof body.label !== "string") {
      return c.json({ error: "label is required" }, 400);
    }
    if (!body.email || typeof body.email !== "string") {
      return c.json({ error: "email is required" }, 400);
    }

    const { specialist, apiKey, isNew } = await provisionSpecialist(db, {
      label: body.label,
      email: body.email,
    });

    let creditGrantedCents = 0;
    if (body.credit_cents && body.credit_cents > 0) {
      const stripeCustomerId = await ensureStripeCustomer(
        db, stripe, specialist.id, body.email, stripePriceId,
      );
      const idempotencyKey = `provision-${specialist.id}-${Date.now()}`;
      await createCreditGrant(stripe, stripeCustomerId, body.credit_cents, idempotencyKey, "paid");
      creditGrantedCents = body.credit_cents;
    }

    return c.json({
      specialist,
      api_key: apiKey,
      api_key_warning: "Store this key securely. It will not be shown again.",
      is_new: isNew,
      credit_granted_cents: creditGrantedCents,
    }, 201);
  });

  // Get specialist by ID (owner or admin)
  app.get("/api/specialists/:id", requireOwnerOrAdmin, async (c) => {
    const id = c.req.param("id");
    const specialist = await getSpecialistById(db, id);

    if (!specialist) {
      return c.json({ error: "Specialist not found" }, 404);
    }

    return c.json({ specialist });
  });

  return app;
}
