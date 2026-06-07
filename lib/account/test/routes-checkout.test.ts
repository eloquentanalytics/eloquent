/**
 * routes-checkout.test.ts — HTTP coverage for the `stripe_checkout_surface`
 * mount on `createAccountApp` (SPEC §6.4, §8, §13.5).
 *
 * The surface (defined in `lib/surfaces`) dispatches the in-process
 * `create_checkout_session` tool with `args = request body` and renders the
 * handler's return value verbatim as a 200 application/json body. The account
 * host owns:
 *
 *   1. Registering the surface (`registerSurface(stripeCheckoutSurface)`).
 *   2. Stamping the bearer middleware on `/api/checkout` so the surface's
 *      `resolvePrincipal` sees a non-anonymous principal.
 *   3. The adapter that merges `ctx.principal.id` into the dispatched args so
 *      the underlying `create_checkout_session` handler receives
 *      `{specialistId, amount_cents}` (SPEC §13.5).
 *   4. The handler itself — `amount_cents` validation, Stripe customer
 *      lookup, gross-with-fee math, and the `stripe.checkout.sessions.create`
 *      call.
 *
 * These tests are RED until the src commit lands the `registerSurface` call
 * plus the `create_checkout_session` handler; until then, `POST /api/checkout`
 * is just a 404 from Hono (the `mountAll` already runs but the surface is not
 * registered).
 *
 * Mocking strategy mirrors `routes-balance.test.ts` + `routes-deposit.test.ts`:
 *   - `lib/api-keys.ts` authenticates `eqk-valid-*` bearers as `spec-id-1`.
 *   - `lib/billing.ts` stubs `ensureStripeCustomer` so we can assert call
 *     arguments without touching a real Postgres.
 *   - `lib/specialists.ts` stubs `getSpecialistById` so the handler resolves
 *     the email without DB access.
 *   - The `stripe` field on `AppDeps` is overridden per test with an in-line
 *     fake that exposes `checkout.sessions.create` as a `vi.fn()`. That lets
 *     us drive the response and assert call args (line items, metadata,
 *     success/cancel URLs) without depending on the Stripe SDK at all.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type Stripe from "stripe";

// ---- Mocks ----------------------------------------------------------------

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token !== "string" || !token.startsWith("eqk-valid-")) return null;
    return { specialistId: "spec-id-1", email: "u@e.co" };
  }),
}));

vi.mock("../src/lib/billing.js", () => ({
  // The cheap stubs the other routes touch resolve their imports here.
  ensureStripeCustomer: vi.fn(async () => "cus_test_123"),
  createCreditGrant: vi.fn(async () => ({ granted: true, grantId: "grant-1" })),
  recordUsageEvent: vi.fn(async () => ({ recorded: true, eventId: "evt-1" })),
  getEffectiveBalance: vi.fn(async () => ({
    balanceCents: 0, usageCents: 0, heldCents: 0,
  })),
}));

vi.mock("../src/lib/specialists.js", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/specialists.js")>(
    "../src/lib/specialists.js",
  );
  return {
    ...actual,
    resolveBillingRoot: vi.fn(async (_db: unknown, id: string) => id),
    getSpecialistById: vi.fn(async (_db: unknown, id: string) => ({
      id,
      ownerId: null,
      email: "u@e.co",
      auth0UserId: "auth0|u",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      walletAddress: null,
      disabledAt: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    })),
    upsertSpecialist: vi.fn(async () => ({
      specialist: { id: "spec-id-1", email: "u@e.co" },
      isNew: false,
    })),
  };
});

import { buildApp, fetchApp } from "./_setup.js";
import * as billingMock from "../src/lib/billing.js";

const VALID_BEARER = "eqk-valid-xxx";
const BAD_BEARER = "eqk-bad-xxx";

/**
 * Build a fake Stripe object exposing `checkout.sessions.create` as a vi.fn.
 * The returned mock includes `url` and `id` so the handler has something to
 * forward back to the caller.
 */
function makeFakeStripe(): {
  stripe: Stripe;
  create: ReturnType<typeof vi.fn>;
} {
  const create = vi.fn(async (params: unknown) => {
    // Echo enough back for the handler to render a useful response. The
    // tests don't care about the rest of the Stripe Session shape.
    void params;
    return {
      id: "cs_test_abc123",
      url: "https://checkout.stripe.com/c/cs_test_abc123",
    } as unknown as Stripe.Checkout.Session;
  });
  const stripe = {
    checkout: { sessions: { create } },
  } as unknown as Stripe;
  return { stripe, create };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ---------------------------------------------------------------------------

describe("POST /api/checkout — stripe_checkout_surface mount (SPEC §6.4, §13.5)", () => {
  it("401 {error:'Authentication required'} when no bearer is presented", async () => {
    const { stripe, create } = makeFakeStripe();
    const app = buildApp({ stripe });
    const res = await fetchApp(app, "/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_cents: 5000 }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
    // Handler must NOT be invoked on the anonymous short-circuit.
    expect(create).not.toHaveBeenCalled();
    expect(billingMock.ensureStripeCustomer).not.toHaveBeenCalled();
  });

  it("401 when bearer is rejected by lookupApiKey (auth runs before the surface)", async () => {
    const { stripe, create } = makeFakeStripe();
    const app = buildApp({ stripe });
    const res = await fetchApp(app, "/api/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${BAD_BEARER}`,
      },
      body: JSON.stringify({ amount_cents: 5000 }),
    });
    expect(res.status).toBe(401);
    expect(create).not.toHaveBeenCalled();
    expect(billingMock.ensureStripeCustomer).not.toHaveBeenCalled();
  });

  it("400 when no body is provided (amount_cents missing → handler validation)", async () => {
    const { stripe, create } = makeFakeStripe();
    const app = buildApp({ stripe });
    const res = await fetchApp(app, "/api/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${VALID_BEARER}`,
      },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("400 when amount_cents=50 (below minimum)", async () => {
    const { stripe, create } = makeFakeStripe();
    const app = buildApp({ stripe });
    const res = await fetchApp(app, "/api/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${VALID_BEARER}`,
      },
      body: JSON.stringify({ amount_cents: 50 }),
    });
    expect(res.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("400 when amount_cents=200000 (above maximum)", async () => {
    const { stripe, create } = makeFakeStripe();
    const app = buildApp({ stripe });
    const res = await fetchApp(app, "/api/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${VALID_BEARER}`,
      },
      body: JSON.stringify({ amount_cents: 200000 }),
    });
    expect(res.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("400 when amount_cents is not an integer (e.g. 1234.5)", async () => {
    const { stripe, create } = makeFakeStripe();
    const app = buildApp({ stripe });
    const res = await fetchApp(app, "/api/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${VALID_BEARER}`,
      },
      body: JSON.stringify({ amount_cents: 1234.5 }),
    });
    expect(res.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("200 + {url, session_id} on amount_cents=5000 with valid bearer", async () => {
    const { stripe, create } = makeFakeStripe();
    const app = buildApp({ stripe });
    const res = await fetchApp(app, "/api/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${VALID_BEARER}`,
      },
      body: JSON.stringify({ amount_cents: 5000 }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      url: "https://checkout.stripe.com/c/cs_test_abc123",
      session_id: "cs_test_abc123",
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("invokes ensureStripeCustomer with (db, stripe, specialistId, email) via the adapter", async () => {
    const { stripe } = makeFakeStripe();
    const app = buildApp({ stripe });
    const res = await fetchApp(app, "/api/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${VALID_BEARER}`,
      },
      body: JSON.stringify({ amount_cents: 5000 }),
    });
    expect(res.status).toBe(200);

    expect(billingMock.ensureStripeCustomer).toHaveBeenCalledTimes(1);
    const callArgs = (billingMock.ensureStripeCustomer as unknown as ReturnType<typeof vi.fn>)
      .mock.calls[0];
    // (db, stripe, specialistId, email)
    expect(callArgs[2]).toBe("spec-id-1");
    expect(callArgs[3]).toBe("u@e.co");
  });

  it("calls stripe.checkout.sessions.create with canonical params (no service fee)", async () => {
    const { stripe, create } = makeFakeStripe();
    // serviceFeeRate=0 (the _setup default) → gross == amount_cents.
    const app = buildApp({ stripe });
    const res = await fetchApp(app, "/api/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${VALID_BEARER}`,
      },
      body: JSON.stringify({ amount_cents: 5000 }),
    });
    expect(res.status).toBe(200);

    expect(create).toHaveBeenCalledTimes(1);
    const params = create.mock.calls[0][0] as Record<string, unknown>;
    expect(params.payment_method_types).toEqual(["card"]);
    expect(params.mode).toBe("payment");
    expect(params.customer).toBe("cus_test_123");

    const lineItems = params.line_items as Array<Record<string, unknown>>;
    expect(lineItems).toHaveLength(1);
    const priceData = lineItems[0].price_data as Record<string, unknown>;
    expect(priceData.currency).toBe("usd");
    expect((priceData.product_data as Record<string, unknown>).name)
      .toBe("Eloquent Credits");
    // With serviceFeeRate=0, gross = 5000 * (1 + 0) = 5000.
    expect(priceData.unit_amount).toBe(5000);
    expect(lineItems[0].quantity).toBe(1);

    expect(params.metadata).toEqual({
      credit_amount_cents: "5000",
      source_app: "account",
    });

    expect(params.success_url).toBe("http://localhost:3000/pricing?success=true");
    expect(params.cancel_url).toBe("http://localhost:3000/pricing?canceled=true");
  });

  it("applies the service fee to gross: amount_cents=5000 + serviceFeeRate=0.1 → unit_amount=5500", async () => {
    const { stripe, create } = makeFakeStripe();
    const app = buildApp({ stripe, serviceFeeRate: 0.1 });
    const res = await fetchApp(app, "/api/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${VALID_BEARER}`,
      },
      body: JSON.stringify({ amount_cents: 5000 }),
    });
    expect(res.status).toBe(200);

    const params = create.mock.calls[0][0] as Record<string, unknown>;
    const priceData = (params.line_items as Array<Record<string, unknown>>)[0]
      .price_data as Record<string, unknown>;
    // round(5000 * 1.1) = 5500
    expect(priceData.unit_amount).toBe(5500);
    // Metadata still records the *credit* amount (pre-fee).
    expect((params.metadata as Record<string, unknown>).credit_amount_cents)
      .toBe("5000");
  });
});
