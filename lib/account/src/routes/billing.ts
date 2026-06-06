import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import type postgres from "postgres";
import type Stripe from "stripe";
import {
  ensureStripeCustomer,
  getEffectiveBalance,
  recordUsageEvent,
  createCreditGrant,
  placeHold,
  settleHold,
  releaseHold,
} from "../lib/billing.js";
import { getSpecialistById } from "../lib/specialists.js";

export interface BillingRouteDeps {
  db: postgres.Sql;
  stripe: Stripe;
  internalGate: MiddlewareHandler;
  requireOwner: MiddlewareHandler;
}

export function createBillingRoutes(deps: BillingRouteDeps): Hono {
  const { db, stripe, internalGate, requireOwner } = deps;
  const app = new Hono();

  // Ensure Stripe customer (authenticated + internal gate). SPEC §6.4.
  app.post("/api/billing/ensure-customer", internalGate, async (c) => {
    const body = await c.req.json<{ specialist_id: string; email: string }>();
    if (!body.specialist_id || !body.email) {
      return c.json({ error: "specialist_id and email are required" }, 400);
    }
    const stripeCustomerId = await ensureStripeCustomer(
      db, stripe, body.specialist_id, body.email,
    );
    return c.json({ stripe_customer_id: stripeCustomerId });
  });

  // Balance (owner only). Local ledger.
  app.get("/api/billing/balance/:id", requireOwner, async (c) => {
    const specialistId = c.req.param("id");
    const specialist = await getSpecialistById(db, specialistId);
    if (!specialist) return c.json({ error: "Specialist not found" }, 404);

    const { balanceCents, usageCents, heldCents } = await getEffectiveBalance(db, specialistId);
    return c.json({
      balance_cents: balanceCents,
      balance: `$${(balanceCents / 100).toFixed(2)}`,
      usage_cents: usageCents,
      held_cents: heldCents,
    });
  });

  // Record usage (authenticated + internal gate). SPEC §6.4.
  app.post("/api/billing/meter", internalGate, async (c) => {
    const body = await c.req.json<{
      specialist_id: string;
      cost_mills: number;
      identifier: string;
      metadata?: Record<string, unknown>;
    }>();
    if (!body.specialist_id || body.cost_mills == null || !body.identifier) {
      return c.json({ error: "specialist_id, cost_mills, and identifier are required" }, 400);
    }
    if (!Number.isInteger(body.cost_mills) || body.cost_mills < 0) {
      return c.json({ error: "cost_mills must be a non-negative integer" }, 400);
    }
    const result = await recordUsageEvent(db, {
      actorSpecialistId: body.specialist_id,
      costMills: body.cost_mills,
      identifier: body.identifier,
      metadata: body.metadata ?? null,
    });
    if (result.recorded) return c.json({ recorded: true });
    if (result.reason === "duplicate") return c.json({ recorded: false, reason: "duplicate" });
    if (result.reason === "insufficient_balance") {
      return c.json({ recorded: false, reason: "insufficient_balance" }, 409);
    }
    return c.json({ recorded: false, reason: "cap_exceeded", cap: result.cap }, 409);
  });

  // Credit grant (authenticated + internal gate). SPEC §6.4.
  app.post("/api/billing/credit", internalGate, async (c) => {
    const body = await c.req.json<{
      specialist_id: string;
      amount_cents: number;
      idempotency_key: string;
      category?: "paid" | "promotional" | "reversal";
      source?: string;
      expires_at?: string;
      metadata?: Record<string, unknown>;
    }>();
    if (!body.specialist_id || body.amount_cents == null || !body.idempotency_key) {
      return c.json({ error: "specialist_id, amount_cents, and idempotency_key are required" }, 400);
    }
    const result = await createCreditGrant(db, {
      specialistId: body.specialist_id,
      amountCents: body.amount_cents,
      idempotencyKey: body.idempotency_key,
      category: body.category,
      source: body.source,
      metadata: body.metadata ?? null,
      expiresAt: body.expires_at ?? null,
      actorSpecialistId: c.get("specialistId") ?? null,
    });
    if (result.granted) return c.json({ granted: true, grant_id: result.grantId });
    if (result.reason === "sign_mismatch") return c.json({ error: "sign mismatch" }, 400);
    return c.json({ granted: false, reason: "duplicate", grant_id: result.grantId });
  });

  // Place hold (authenticated + internal gate). SPEC §6.4 + §7.5.
  app.post("/api/billing/holds", internalGate, async (c) => {
    const body = await c.req.json<{
      specialist_id: string;
      cost_mills: number;
      identifier: string;
      ttl_seconds?: number;
    }>();
    if (!body.specialist_id || body.cost_mills == null || !body.identifier) {
      return c.json({ error: "specialist_id, cost_mills, and identifier are required" }, 400);
    }
    if (!Number.isInteger(body.cost_mills) || body.cost_mills < 0) {
      return c.json({ error: "cost_mills must be a non-negative integer" }, 400);
    }
    const result = await placeHold(db, {
      actorSpecialistId: body.specialist_id,
      costMills: body.cost_mills,
      identifier: body.identifier,
      ttlSeconds: body.ttl_seconds,
    });
    if (result.placed) {
      return c.json({
        placed: true,
        hold_id: result.holdId,
        expires_at: toIso(result.expiresAt),
      });
    }
    if (result.reason === "duplicate") {
      // Idempotent re-hit on an active hold — 200.
      return c.json({
        placed: false,
        reason: "duplicate",
        hold_id: result.holdId,
        expires_at: toIso(result.expiresAt),
      });
    }
    if (result.reason === "insufficient_balance") {
      return c.json({ placed: false, reason: "insufficient_balance" }, 409);
    }
    if (result.reason === "cap_exceeded") {
      return c.json({ placed: false, reason: "cap_exceeded", cap: result.cap }, 409);
    }
    // identifier_closed
    return c.json({ placed: false, reason: "identifier_closed" }, 409);
  });

  // Settle hold (authenticated + internal gate). SPEC §6.4 + §7.6.
  app.post("/api/billing/holds/:id/settle", internalGate, async (c) => {
    const holdId = c.req.param("id");
    const body = await c.req.json<{
      identifier: string;
      final_cost_mills?: number;
      metadata?: Record<string, unknown>;
    }>();
    if (!body.identifier) {
      return c.json({ error: "identifier is required" }, 400);
    }
    if (body.final_cost_mills != null) {
      if (!Number.isInteger(body.final_cost_mills) || body.final_cost_mills < 0) {
        return c.json({ error: "final_cost_mills must be a non-negative integer" }, 400);
      }
    }
    const result = await settleHold(db, {
      holdId,
      eventIdentifier: body.identifier,
      finalCostMills: body.final_cost_mills,
      metadata: body.metadata ?? null,
    });
    if (result.settled) {
      return c.json({
        settled: true,
        event_id: result.eventId,
        refunded_mills: result.refundedMills,
      });
    }
    if (result.reason === "not_found") {
      return c.json({ settled: false, reason: "not_found" }, 404);
    }
    return c.json({ settled: false, reason: result.reason }, 409);
  });

  // Release hold (authenticated + internal gate). SPEC §6.4 + §7.7.
  app.post("/api/billing/holds/:id/release", internalGate, async (c) => {
    const holdId = c.req.param("id");
    // Body is `{}`; tolerate missing/empty/invalid JSON gracefully.
    try {
      await c.req.json();
    } catch {
      // empty body is fine.
    }
    const result = await releaseHold(db, { holdId });
    if (result.released) {
      return c.json({ released: true, already_closed: result.alreadyClosed });
    }
    if (result.reason === "not_found") {
      return c.json({ released: false, reason: "not_found" }, 404);
    }
    // settled (terminal)
    return c.json({ released: false, reason: "settled" }, 409);
  });

  return app;
}

function toIso(d: Date | string): string {
  return typeof d === "string" ? d : d.toISOString();
}
