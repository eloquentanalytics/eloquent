/**
 * routes-balance.test.ts — HTTP coverage for the `billing_balance_surface`
 * mount on `createAccountApp` (SPEC §7.2, §8, §13.5).
 *
 * The surface (defined in `lib/surfaces`) dispatches the in-process
 * `get_balance` tool with empty args and renders the handler's return value
 * verbatim as a 200 application/json body. The account host owns:
 *
 *   1. Registering the surface (`registerSurface(billingBalanceSurface)`).
 *   2. Stamping the bearer middleware on `/api/balance` so the surface's
 *      `resolvePrincipal` sees a non-anonymous principal.
 *   3. The adapter that merges `ctx.principal.id` into the dispatched args so
 *      the underlying `get_balance` handler receives `{specialistId}` even
 *      though the surface itself dispatches `args: {}` (SPEC §13.5).
 *
 * These tests are RED until the src commit lands the `registerSurface` call
 * (the `mountAll` already runs in `createAccountApp`, but until the surface
 * is registered, `GET /api/balance` is just a 404 from Hono).
 *
 * Mocking strategy mirrors `routes-deposit.test.ts`:
 *   - `lib/api-keys.ts` authenticates `eqk-valid-*` bearers as `spec-id-1`.
 *   - `lib/billing.ts` stubs `getEffectiveBalance` so we can assert both the
 *     response shape and the specialist id forwarded by the adapter.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---- Mocks ----------------------------------------------------------------

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token !== "string" || !token.startsWith("eqk-valid-")) return null;
    return { specialistId: "spec-id-1", email: "u@e.co" };
  }),
}));

vi.mock("../src/lib/billing.js", () => ({
  // §7.2 — drive the per-test outcome by tweaking the return value.
  getEffectiveBalance: vi.fn(async () => ({
    balanceCents: 12345,
    usageCents: 678,
    heldCents: 90,
  })),
  // Cheap stubs so unrelated imports resolve.
  createCreditGrant: vi.fn(async () => ({ granted: true, grantId: "grant-1" })),
  ensureStripeCustomer: vi.fn(async () => "cus_test_123"),
  recordUsageEvent: vi.fn(async () => ({ recorded: true, eventId: "evt-1" })),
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  // Default return — individual tests may override.
  (billingMock.getEffectiveBalance as unknown as ReturnType<typeof vi.fn>)
    .mockResolvedValue({ balanceCents: 12345, usageCents: 678, heldCents: 90 });
});

// ---------------------------------------------------------------------------

describe("GET /api/balance — billing_balance_surface mount (SPEC §13.5)", () => {
  it("401 {error:'Authentication required'} when no bearer is presented", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/balance", { method: "GET" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
    // Handler must NOT be invoked on the anonymous short-circuit.
    expect(billingMock.getEffectiveBalance).not.toHaveBeenCalled();
  });

  it("401 when bearer is rejected by lookupApiKey (auth runs before the surface)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/balance", {
      method: "GET",
      headers: { Authorization: `Bearer ${BAD_BEARER}` },
    });
    expect(res.status).toBe(401);
    expect(billingMock.getEffectiveBalance).not.toHaveBeenCalled();
  });

  it("200 + handler's effective-balance shape on a valid bearer", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/balance", {
      method: "GET",
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      balanceCents: 12345,
      usageCents: 678,
      heldCents: 90,
    });
  });

  it("invokes getEffectiveBalance with the bearer's specialistId via the adapter", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/balance", {
      method: "GET",
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    expect(billingMock.getEffectiveBalance).toHaveBeenCalledTimes(1);
    // The adapter in `createAccountApp` merges `specialistId` from the
    // authenticated principal into the (otherwise empty) args before calling
    // the underlying handler. The handler then calls `getEffectiveBalance(db,
    // specialistId)`.
    const callArgs = (billingMock.getEffectiveBalance as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1]).toBe("spec-id-1");
  });
});
