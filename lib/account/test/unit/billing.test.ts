/**
 * Unit tests for `lib/account/src/lib/billing.ts`.
 *
 * Coverage targets:
 *   - ensureStripeCustomer
 *     - throws when the specialist doesn't exist
 *     - returns existing stripe_customer_id without hitting Stripe
 *     - creates a Stripe customer + writes back the id when missing
 *   - createCreditGrant
 *     - sign_mismatch for paid/promotional with non-positive amount
 *     - sign_mismatch for reversal with non-negative amount
 *   - getEffectiveBalance
 *     - returns zeros when the specialist doesn't exist
 *     - balance is clamped at zero when consumed exceeds granted
 *     - swallows postgres "undefined_table" (42P01) when usage_holds is missing
 */

import { describe, it, expect, vi } from "vitest";
import type postgres from "postgres";
import type Stripe from "stripe";
import {
  ensureStripeCustomer,
  createCreditGrant,
  getEffectiveBalance,
} from "../../src/lib/billing.js";

type FakeSql = postgres.Sql & ReturnType<typeof vi.fn> & {
  json: (v: unknown) => unknown;
};

function fakeTxSql(): FakeSql {
  const tag = vi.fn() as unknown as FakeSql;
  tag.json = (v) => v;
  return tag;
}

describe("billing: ensureStripeCustomer", () => {
  it("throws when the specialist is missing", async () => {
    const sql = fakeTxSql();
    sql.mockResolvedValueOnce([]); // SELECT stripe_customer_id -> none
    const stripe = {
      customers: { create: vi.fn() },
    } as unknown as Stripe;

    await expect(
      ensureStripeCustomer(sql, stripe, "missing", "u@e.co"),
    ).rejects.toThrow("Specialist not found: missing");
  });

  it("returns the existing stripe_customer_id and skips Stripe", async () => {
    const sql = fakeTxSql();
    sql.mockResolvedValueOnce([{ stripe_customer_id: "cus_existing" }]);
    const create = vi.fn();
    const stripe = {
      customers: { create },
    } as unknown as Stripe;

    const out = await ensureStripeCustomer(sql, stripe, "spec-1", "u@e.co");
    expect(out).toBe("cus_existing");
    expect(create).not.toHaveBeenCalled();
  });

  it("creates a new Stripe customer and writes the id back when missing", async () => {
    const sql = fakeTxSql();
    sql.mockResolvedValueOnce([{ stripe_customer_id: null }]); // SELECT
    sql.mockResolvedValueOnce([]); // UPDATE
    const create = vi.fn(async () => ({ id: "cus_new" }));
    const stripe = {
      customers: { create },
    } as unknown as Stripe;

    const out = await ensureStripeCustomer(sql, stripe, "spec-1", "u@e.co");
    expect(out).toBe("cus_new");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toEqual({
      email: "u@e.co",
      metadata: { specialist_id: "spec-1" },
    });
    expect(create.mock.calls[0][1]).toEqual({
      idempotencyKey: "eq-customer-spec-1",
    });

    // UPDATE substituted values include the new customer id and the
    // specialist id.
    const updateValues = sql.mock.calls[1].slice(1);
    expect(updateValues).toContain("cus_new");
    expect(updateValues).toContain("spec-1");
  });
});

describe("billing: createCreditGrant sign rules", () => {
  it("rejects paid grants with amount <= 0 as sign_mismatch", async () => {
    const sql = fakeTxSql();
    const out = await createCreditGrant(sql, {
      specialistId: "spec-1",
      amountCents: 0,
      idempotencyKey: "k1",
      category: "paid",
    });
    expect(out).toEqual({ granted: false, reason: "sign_mismatch" });
    // Should not have hit the DB at all.
    expect(sql.mock.calls).toHaveLength(0);
  });

  it("rejects promotional grants with negative amount as sign_mismatch", async () => {
    const sql = fakeTxSql();
    const out = await createCreditGrant(sql, {
      specialistId: "spec-1",
      amountCents: -10,
      idempotencyKey: "k2",
      category: "promotional",
    });
    expect(out).toEqual({ granted: false, reason: "sign_mismatch" });
  });

  it("rejects reversal grants with amount >= 0 as sign_mismatch", async () => {
    const sql = fakeTxSql();
    const out = await createCreditGrant(sql, {
      specialistId: "spec-1",
      amountCents: 5,
      idempotencyKey: "k3",
      category: "reversal",
    });
    expect(out).toEqual({ granted: false, reason: "sign_mismatch" });
  });

  it("defaults category to 'paid' and applies the paid sign rule", async () => {
    const sql = fakeTxSql();
    // No category -> defaults to paid -> amount=0 should be sign_mismatch.
    const out = await createCreditGrant(sql, {
      specialistId: "spec-1",
      amountCents: 0,
      idempotencyKey: "k4",
    });
    expect(out).toEqual({ granted: false, reason: "sign_mismatch" });
  });
});

describe("billing: getEffectiveBalance", () => {
  it("returns all zeros when the specialist row is missing", async () => {
    const sql = fakeTxSql();
    sql.mockResolvedValueOnce([]); // SELECT id, owner_id -> none
    const out = await getEffectiveBalance(sql, "missing");
    expect(out).toEqual({ balanceCents: 0, usageCents: 0, heldCents: 0 });
  });

  it("clamps balance at zero when consumed exceeds granted", async () => {
    const sql = fakeTxSql();
    // 1) readSpecialist -> root row (owner_id null).
    sql.mockResolvedValueOnce([{ id: "spec-1", owner_id: null }]);
    // 2) granted sum.
    sql.mockResolvedValueOnce([{ sum: 100 }]); // 100 cents granted
    // 3) listAgentsOfRoot -> no agents.
    sql.mockResolvedValueOnce([]);
    // 4) consumed mills (1000 mills = 100 cents).
    sql.mockResolvedValueOnce([{ sum: 5000n }]); // 500 cents consumed
    // 5) held mills.
    sql.mockResolvedValueOnce([{ sum: 0n }]);
    // 6) recent (30d) mills.
    sql.mockResolvedValueOnce([{ sum: 5000n }]);

    const out = await getEffectiveBalance(sql, "spec-1");
    // 100 granted - 500 consumed = -400, clamped to 0.
    expect(out.balanceCents).toBe(0);
    expect(out.usageCents).toBe(500);
    expect(out.heldCents).toBe(0);
  });

  it("returns positive balance when granted > consumed + held", async () => {
    const sql = fakeTxSql();
    sql.mockResolvedValueOnce([{ id: "spec-1", owner_id: null }]);
    sql.mockResolvedValueOnce([{ sum: 1000 }]); // 1000 cents granted
    sql.mockResolvedValueOnce([]); // no agents
    sql.mockResolvedValueOnce([{ sum: 2000n }]); // 200 cents consumed
    sql.mockResolvedValueOnce([{ sum: 500n }]); //  50 cents held
    sql.mockResolvedValueOnce([{ sum: 2000n }]); // 200 cents recent

    const out = await getEffectiveBalance(sql, "spec-1");
    expect(out.balanceCents).toBe(750); // 1000 - 200 - 50
    expect(out.heldCents).toBe(50);
    expect(out.usageCents).toBe(200);
  });

  it("swallows postgres undefined_table (42P01) when usage_holds doesn't exist", async () => {
    const sql = fakeTxSql();
    sql.mockResolvedValueOnce([{ id: "spec-1", owner_id: null }]);
    sql.mockResolvedValueOnce([{ sum: 100 }]); // granted
    sql.mockResolvedValueOnce([]); // no agents
    sql.mockResolvedValueOnce([{ sum: 0n }]); // consumed
    // usage_holds query -> undefined_table error.
    const err = Object.assign(new Error("relation does not exist"), {
      code: "42P01",
    });
    sql.mockRejectedValueOnce(err);
    sql.mockResolvedValueOnce([{ sum: 0n }]); // recent

    const out = await getEffectiveBalance(sql, "spec-1");
    expect(out.balanceCents).toBe(100);
    expect(out.heldCents).toBe(0);
  });

  it("rethrows non-undefined_table errors from the usage_holds query", async () => {
    const sql = fakeTxSql();
    sql.mockResolvedValueOnce([{ id: "spec-1", owner_id: null }]);
    sql.mockResolvedValueOnce([{ sum: 100 }]);
    sql.mockResolvedValueOnce([]);
    sql.mockResolvedValueOnce([{ sum: 0n }]);
    sql.mockRejectedValueOnce(
      Object.assign(new Error("kaboom"), { code: "08006" }),
    );

    await expect(getEffectiveBalance(sql, "spec-1")).rejects.toThrow("kaboom");
  });
});
