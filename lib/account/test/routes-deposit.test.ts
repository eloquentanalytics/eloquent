/**
 * routes-deposit.test.ts — HTTP coverage for SPEC §6.6 (x402 USDC deposit).
 *
 * Audit F3: `POST /api/deposit` is unimplemented. These tests are RED until
 * the route is added in a follow-up src commit; they should pass once the
 * route handler matches the §6.6 contract.
 *
 * Coverage:
 *   - 401 when no bearer is presented.
 *   - 503 when X402_FACILITATOR_URL or X402_RECEIVE_ADDRESS is empty.
 *   - Phase 1: no X-Payment → 402 with the paywall JSON.
 *   - Phase 2:
 *       * verify → settle → credit happy path (200 + X-Payment-Response).
 *       * verify failure echoes the facilitator reason.
 *       * settle failure after verify success → 502.
 *       * grant insertion failure after successful settle → 502 + tx_hash
 *         logged for operator reconciliation.
 *   - Service-fee math (round(paid_cents / (1 + serviceFeeRate))).
 *   - Body validation (missing / negative / non-finite amount_usd → 400).
 *
 * Mocking strategy:
 *   - The api-keys mock authenticates bearers starting with `eqk-valid-`.
 *   - The billing mock stubs createCreditGrant so the test can drive its
 *     return value per-case.
 *   - The specialists mock stubs resolveBillingRoot so the route always knows
 *     where to credit, with no real DB.
 *   - `global.fetch` is replaced with a `vi.fn()` to stand in for the
 *     facilitator client; the per-test `mockResolvedValueOnce` queue dictates
 *     verify-then-settle outcomes in call order.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ---- Mocks ----------------------------------------------------------------

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token !== "string" || !token.startsWith("eqk-valid-")) return null;
    return { specialistId: "spec-id-1", email: "u@e.co" };
  }),
}));

vi.mock("../src/lib/billing.js", () => ({
  // §7.4 — drive the per-test outcome with mockResolvedValueOnce.
  createCreditGrant: vi.fn(async () => ({ granted: true, grantId: "grant-1" })),
  // The other billing exports are referenced by other routes mounted on the
  // app; we provide cheap stubs so the module import resolves cleanly.
  ensureStripeCustomer: vi.fn(async () => "cus_test_123"),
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
    // The deposit route resolves the billing root before crediting (§6.6 step
    // 4). The mock returns the owner id; for the canonical test specialist
    // (`spec-id-1`, an owner) that's the same id back.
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

// Canonical configured x402 env — used by all tests except the 503 cases.
const X402_DEPS = {
  x402FacilitatorUrl: "https://facilitator.test",
  x402ReceiveAddress: "0xReceive",
  x402Network: "base",
  x402Asset: "USDC",
} as const;

// Helper — a minimal facilitator success response.
function facilitatorOk(payload: Record<string, unknown>): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

// Helper — build a base64-encoded X-Payment header payload. The decoded JSON
// shape doesn't matter to these tests because the facilitator is mocked; the
// route only needs to be able to decode it without throwing.
function encodeXPayment(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

const FETCH_BACKUP = global.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  // Silence warn lines from the (configured-on) x402 path.
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  // Replace fetch per test; tests queue responses with mockResolvedValueOnce.
  global.fetch = vi.fn() as unknown as typeof fetch;
});

afterEach(() => {
  global.fetch = FETCH_BACKUP;
});

// ---------------------------------------------------------------------------
// Auth & configuration gates
// ---------------------------------------------------------------------------

describe("POST /api/deposit — auth & configuration (SPEC §6.6)", () => {
  it("401 when no Authorization header is present", async () => {
    const app = buildApp(X402_DEPS);
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_usd: 25 }),
    });
    expect(res.status).toBe(401);
  });

  it("503 when X402_FACILITATOR_URL is empty (regardless of body)", async () => {
    const app = buildApp({ ...X402_DEPS, x402FacilitatorUrl: "" });
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ amount_usd: 25 }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "x402 deposit not configured" });
    expect(billingMock.createCreditGrant).not.toHaveBeenCalled();
  });

  it("503 when X402_RECEIVE_ADDRESS is empty (regardless of body)", async () => {
    const app = buildApp({ ...X402_DEPS, x402ReceiveAddress: "" });
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      // even garbage body should not get past the 503
      body: JSON.stringify({ amount_usd: "garbage" }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "x402 deposit not configured" });
    expect(billingMock.createCreditGrant).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Phase 1 — no X-Payment header → 402 with paywall JSON
// ---------------------------------------------------------------------------

describe("POST /api/deposit — Phase 1 paywall (SPEC §6.6)", () => {
  it("402 + paywall JSON for a valid amount_usd with no X-Payment header", async () => {
    const app = buildApp(X402_DEPS);
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ amount_usd: 25 }),
    });

    expect(res.status).toBe(402);
    const body = await res.json() as {
      x402Version: number;
      error: string;
      accepts: Array<Record<string, unknown>>;
    };

    expect(body.x402Version).toBe(1);
    expect(typeof body.error).toBe("string");
    expect(Array.isArray(body.accepts)).toBe(true);
    expect(body.accepts).toHaveLength(1);

    const entry = body.accepts[0];
    expect(entry.scheme).toBe("exact");
    expect(entry.network).toBe(X402_DEPS.x402Network);
    expect(entry.asset).toBe("USDC");
    // 25 USD → 25_000_000 USDC base units (6 decimals). Stored as a string per
    // the x402 protocol so JSON consumers don't lose precision on large values.
    expect(entry.maxAmountRequired).toBe("25000000");
    expect(entry.payTo).toBe(X402_DEPS.x402ReceiveAddress);
    expect(typeof entry.resource).toBe("string");
    expect(entry.mimeType).toBe("application/json");

    // The facilitator must NOT have been called in Phase 1.
    expect(global.fetch).not.toHaveBeenCalled();
    expect(billingMock.createCreditGrant).not.toHaveBeenCalled();
  });

  it("400 when amount_usd is missing", async () => {
    const app = buildApp(X402_DEPS);
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    expect(billingMock.createCreditGrant).not.toHaveBeenCalled();
  });

  it("400 when amount_usd is negative", async () => {
    const app = buildApp(X402_DEPS);
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ amount_usd: -10 }),
    });
    expect(res.status).toBe(400);
    expect(billingMock.createCreditGrant).not.toHaveBeenCalled();
  });

  it("400 when amount_usd is not a finite number", async () => {
    const app = buildApp(X402_DEPS);
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ amount_usd: "not-a-number" }),
    });
    expect(res.status).toBe(400);
    expect(billingMock.createCreditGrant).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Phase 2 — X-Payment present
// ---------------------------------------------------------------------------

describe("POST /api/deposit — Phase 2 verify→settle→credit (SPEC §6.6)", () => {
  it("200 + X-Payment-Response + creates a 'paid' x402 grant on the happy path", async () => {
    // Queue: 1st fetch = verify, 2nd fetch = settle (per §6.6 ordering).
    (global.fetch as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(facilitatorOk({ isValid: true }))
      .mockResolvedValueOnce(facilitatorOk({
        success: true,
        txHash: "0xdeadbeef",
        networkId: "base-mainnet",
        payer: "0xPayer",
      }));

    const app = buildApp(X402_DEPS);
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
        "X-Payment": encodeXPayment({ scheme: "exact", value: "25000000" }),
      },
      body: JSON.stringify({ amount_usd: 25 }),
    });

    expect(res.status).toBe(200);

    const body = await res.json() as {
      deposited_cents: number;
      credited_cents: number;
      grant_id: string;
      tx_hash: string;
    };
    // service fee = 0 in _setup → credited == deposited.
    // 25 USDC = 25_000_000 base units → paid_cents = 2500.
    expect(body.deposited_cents).toBe(2500);
    expect(body.credited_cents).toBe(2500);
    expect(body.tx_hash).toBe("0xdeadbeef");
    expect(body.grant_id).toBe("grant-1");

    // X-Payment-Response header is set on success (§6.6 step 5).
    const xpr = res.headers.get("X-Payment-Response");
    expect(typeof xpr).toBe("string");
    expect(xpr && xpr.length > 0).toBe(true);

    // The facilitator was hit twice (verify then settle) in that order.
    expect(global.fetch).toHaveBeenCalledTimes(2);
    const calls = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls;
    const firstUrl = String(calls[0][0]);
    const secondUrl = String(calls[1][0]);
    expect(firstUrl).toMatch(/\/verify(\b|$)/);
    expect(secondUrl).toMatch(/\/settle(\b|$)/);

    // The credit-grant call is the canonical x402 shape per §6.6.
    expect(billingMock.createCreditGrant).toHaveBeenCalledTimes(1);
    const grantArgs = (billingMock.createCreditGrant as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as Record<string, unknown>;
    expect(grantArgs.category).toBe("paid");
    expect(grantArgs.source).toBe("x402");
    // SPEC §6.6 step 4 — idempotencyKey = "x402:" + txHash. The route must
    // include the txHash somewhere in the dedupe key so a re-delivery of the
    // same X-Payment is a no-op at the grant layer.
    expect(String(grantArgs.idempotencyKey)).toContain("0xdeadbeef");
  });

  it("402 + facilitator's reason when verify reports isValid=false", async () => {
    (global.fetch as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(facilitatorOk({
        isValid: false,
        invalidReason: "payment expired",
      }));

    const app = buildApp(X402_DEPS);
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
        "X-Payment": encodeXPayment({ scheme: "exact" }),
      },
      body: JSON.stringify({ amount_usd: 25 }),
    });

    expect(res.status).toBe(402);
    const body = await res.json() as { error: string };
    // Facilitator's reason must be echoed somewhere in the error message.
    expect(body.error).toContain("payment expired");

    // Verify happened; settle MUST NOT have been called on a verify failure.
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(billingMock.createCreditGrant).not.toHaveBeenCalled();
  });

  it("502 {error:'Settle failed'} when verify succeeds but settle fails", async () => {
    (global.fetch as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(facilitatorOk({ isValid: true }))
      .mockResolvedValueOnce(facilitatorOk({
        success: false,
        reason: "insufficient gas",
      }));

    const app = buildApp(X402_DEPS);
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
        "X-Payment": encodeXPayment({ scheme: "exact" }),
      },
      body: JSON.stringify({ amount_usd: 25 }),
    });

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "x402 settle failed" });

    // Verify+settle both attempted; no credit on settlement failure.
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(billingMock.createCreditGrant).not.toHaveBeenCalled();
  });

  it("502 + tx_hash logged for reconciliation when settle succeeds but grant insert fails", async () => {
    (global.fetch as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(facilitatorOk({ isValid: true }))
      .mockResolvedValueOnce(facilitatorOk({
        success: true,
        txHash: "0xfacefeed",
        networkId: "base-mainnet",
        payer: "0xPayer",
      }));
    // Drive the grant layer to fail for an unexpected reason (NOT a duplicate
    // key — duplicates per §6.6 idempotency are treated as success).
    (billingMock.createCreditGrant as unknown as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error("db down"));

    // Inject a capturing logger so we can assert the loud reconciliation log
    // line. The backend now uses pino through `deps.logger`, not console.error,
    // so spying on console is no longer the right hook.
    const errorCalls: Array<{ obj: unknown; msg: unknown }> = [];
    const noop = () => {};
    const captureLogger = (() => {
      const stub = {
        info: noop,
        warn: noop,
        error: (obj: unknown, msg: unknown) => { errorCalls.push({ obj, msg }); },
        fatal: noop,
        debug: noop,
        trace: noop,
        silent: noop,
        level: "silent",
        child: () => stub,
      };
      return stub as unknown as import("eloquentsurfaces").Logger;
    })();

    const app = buildApp({ ...X402_DEPS, logger: captureLogger });
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
        "X-Payment": encodeXPayment({ scheme: "exact" }),
      },
      body: JSON.stringify({ amount_usd: 25 }),
    });

    expect(res.status).toBe(502);
    const body = await res.json() as { error: string; tx_hash?: string };
    // Response shape per §6.6 — the tx_hash MUST be present so the client can
    // forward it to operators for manual reconciliation.
    expect(body.error).toBeTruthy();
    expect(body.tx_hash).toBe("0xfacefeed");

    // The tx_hash must appear in at least one structured error log so the
    // deployment's journald stream carries it (operators grep for it).
    const loggedAnyTx = errorCalls.some(({ obj }) => {
      try { return JSON.stringify(obj).includes("0xfacefeed"); } catch { return false; }
    });
    expect(loggedAnyTx).toBe(true);

    expect(billingMock.createCreditGrant).toHaveBeenCalledTimes(1);
  });

  it("service-fee math: amount_usd=11 with serviceFeeRate=0.1 → credited_cents=1000", async () => {
    (global.fetch as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(facilitatorOk({ isValid: true }))
      .mockResolvedValueOnce(facilitatorOk({
        success: true,
        txHash: "0xfee",
        networkId: "base-mainnet",
        payer: "0xPayer",
      }));

    const app = buildApp({ ...X402_DEPS, serviceFeeRate: 0.1 });
    const res = await fetchApp(app, "/api/deposit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
        "X-Payment": encodeXPayment({ scheme: "exact" }),
      },
      body: JSON.stringify({ amount_usd: 11 }),
    });

    expect(res.status).toBe(200);
    const body = await res.json() as { deposited_cents: number; credited_cents: number };
    // 11 USDC = 11_000_000 units → paid_cents = 1100.
    // round(1100 / 1.1) = 1000.
    expect(body.deposited_cents).toBe(1100);
    expect(body.credited_cents).toBe(1000);

    // And the grant was created for the credited (post-fee) amount.
    const grantArgs = (billingMock.createCreditGrant as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as Record<string, unknown>;
    expect(grantArgs.amountCents).toBe(1000);
  });
});
