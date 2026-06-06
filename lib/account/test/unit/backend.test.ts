/**
 * Unit tests for `lib/account/src/backend.ts` — SPEC §8 in-process tool
 * handlers.
 *
 * Audit F4: the file is missing 8 of the 17 handlers listed in the §8 tool
 * table. These tests will be RED until `backend.ts` registers all of them.
 *
 * Handlers covered here (failing until added):
 *   - place_hold              (SPEC §7.5)
 *   - settle_hold             (SPEC §7.6)
 *   - release_hold            (SPEC §7.7)
 *   - set_spend_caps          (SPEC §7.8 / specialists.setSpendCaps)
 *   - create_agent            (SPEC §6.2 agent route / specialists.createAgentSpecialist)
 *   - disable_specialist      (SPEC §6.2 disable route / specialists.disableSpecialist)
 *   - enable_specialist       (SPEC §6.2 enable route / specialists.enableSpecialist)
 *   - list_audit_events       (SPEC §6.2 audit route / audit.listAuditEvents)
 *
 * For each handler we assert two properties:
 *   1. It is registered on the dispatch table under the SPEC-mandated tool
 *      name. (The test indexes the table via `backend[<tool_name>]` and
 *      expects a callable.)
 *   2. It is a thin pass-through to the underlying lib function — args are
 *      forwarded with the correct shape, the lib's return value is returned
 *      unchanged, and an error path (unknown id / validation failure / lib
 *      error) propagates correctly.
 *
 * Mocking strategy follows SPEC §8: handlers are thin wrappers around lib
 * functions, so we replace the lib modules wholesale with vitest fakes.
 * No DB or Stripe is touched. The hold lib functions don't exist yet, so
 * we declare them on the mock with `as any` casts and pass `vi.fn()` in
 * the mock factory — tsc accepts the broadened module shape via the `any`
 * cast and the mock factory's structural typing.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type postgres from "postgres";
import type Stripe from "stripe";

// ---------------------------------------------------------------------------
// Mocks — replace the lib modules the backend delegates to.
// ---------------------------------------------------------------------------

vi.mock("../../src/lib/specialists.js", () => ({
  upsertSpecialist: vi.fn(),
  createWalletSpecialist: vi.fn(),
  getSpecialistById: vi.fn(),
  createAgentSpecialist: vi.fn(),
  setSpendCaps: vi.fn(),
  disableSpecialist: vi.fn(),
  enableSpecialist: vi.fn(),
  resolveBillingRoot: vi.fn(),
  rowToSpecialist: vi.fn(),
}));

vi.mock("../../src/lib/api-keys.js", () => ({
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
}));

// `billing.js` may grow `placeUsageHold` / `settleUsageHold` /
// `releaseUsageHold` later. We pre-declare them on the mock so the handler
// can import them once the implementation lands. They are referenced by the
// handler under those names per the natural carrying of SPEC §7.5–§7.7 naming.
vi.mock("../../src/lib/billing.js", () => ({
  ensureStripeCustomer: vi.fn(),
  getEffectiveBalance: vi.fn(),
  recordUsageEvent: vi.fn(),
  createCreditGrant: vi.fn(),
  placeUsageHold: vi.fn(),
  settleUsageHold: vi.fn(),
  releaseUsageHold: vi.fn(),
}));

vi.mock("../../src/lib/audit.js", () => ({
  listAuditEvents: vi.fn(),
  // Pass-throughs for anything else the module exports — the backend itself
  // does not call these but transitive imports might resolve them.
  emitAuditEvent: vi.fn(),
  runInTx: vi.fn(),
}));

import { createAccountBackend } from "../../src/backend.js";
import * as specialistsMod from "../../src/lib/specialists.js";
import * as billingMod from "../../src/lib/billing.js";
import * as auditMod from "../../src/lib/audit.js";

const fakeDb = {} as unknown as postgres.Sql;
const fakeStripe = {} as unknown as Stripe;

function makeBackend() {
  return createAccountBackend({ db: fakeDb, stripe: fakeStripe });
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// place_hold (SPEC §7.5)
// ---------------------------------------------------------------------------

describe("backend §8: place_hold", () => {
  it("is registered on the dispatch table", () => {
    const backend = makeBackend();
    expect(typeof backend.place_hold).toBe("function");
  });

  it("forwards args to placeUsageHold and returns the result", async () => {
    const backend = makeBackend();
    const placeFn = (billingMod as unknown as { placeUsageHold: ReturnType<typeof vi.fn> })
      .placeUsageHold;
    placeFn.mockResolvedValueOnce({
      placed: true,
      holdId: "hold-1",
      expiresAt: "2026-01-01T00:00:00.000Z",
    });

    const out = await backend.place_hold({
      specialistId: "spec-1",
      costMills: 500,
      identifier: "ident-1",
      ttlSeconds: 120,
    });

    expect(out).toEqual({
      placed: true,
      holdId: "hold-1",
      expiresAt: "2026-01-01T00:00:00.000Z",
    });
    expect(placeFn).toHaveBeenCalledTimes(1);
    // First positional arg is the db handle.
    expect(placeFn.mock.calls[0][0]).toBe(fakeDb);
    // The args object should carry the handler input verbatim.
    const argObj = placeFn.mock.calls[0][1] as Record<string, unknown>;
    expect(argObj.specialistId).toBe("spec-1");
    expect(argObj.costMills).toBe(500);
    expect(argObj.identifier).toBe("ident-1");
    expect(argObj.ttlSeconds).toBe(120);
  });

  it("returns the lib's rejection shape unchanged (insufficient_balance)", async () => {
    const backend = makeBackend();
    const placeFn = (billingMod as unknown as { placeUsageHold: ReturnType<typeof vi.fn> })
      .placeUsageHold;
    placeFn.mockResolvedValueOnce({
      placed: false,
      reason: "insufficient_balance",
    });

    const out = await backend.place_hold({
      specialistId: "spec-1",
      costMills: 99999,
      identifier: "ident-broke",
    });

    expect(out).toEqual({ placed: false, reason: "insufficient_balance" });
  });
});

// ---------------------------------------------------------------------------
// settle_hold (SPEC §7.6)
// ---------------------------------------------------------------------------

describe("backend §8: settle_hold", () => {
  it("is registered on the dispatch table", () => {
    const backend = makeBackend();
    expect(typeof backend.settle_hold).toBe("function");
  });

  it("forwards args to settleUsageHold and returns the result", async () => {
    const backend = makeBackend();
    const settleFn = (billingMod as unknown as { settleUsageHold: ReturnType<typeof vi.fn> })
      .settleUsageHold;
    settleFn.mockResolvedValueOnce({
      settled: true,
      eventId: "evt-1",
      refundedMills: 100,
    });

    const out = await backend.settle_hold({
      holdId: "hold-1",
      identifier: "event-ident-1",
      finalCostMills: 400,
      metadata: { foo: "bar" },
    });

    expect(out).toEqual({
      settled: true,
      eventId: "evt-1",
      refundedMills: 100,
    });
    expect(settleFn).toHaveBeenCalledTimes(1);
    expect(settleFn.mock.calls[0][0]).toBe(fakeDb);
    const argObj = settleFn.mock.calls[0][1] as Record<string, unknown>;
    expect(argObj.holdId).toBe("hold-1");
    expect(argObj.identifier).toBe("event-ident-1");
    expect(argObj.finalCostMills).toBe(400);
    expect(argObj.metadata).toEqual({ foo: "bar" });
  });

  it("returns the lib's rejection shape unchanged (over_spend)", async () => {
    const backend = makeBackend();
    const settleFn = (billingMod as unknown as { settleUsageHold: ReturnType<typeof vi.fn> })
      .settleUsageHold;
    settleFn.mockResolvedValueOnce({ settled: false, reason: "over_spend" });

    const out = await backend.settle_hold({
      holdId: "hold-1",
      identifier: "event-ident-2",
      finalCostMills: 9_999_999,
    });

    expect(out).toEqual({ settled: false, reason: "over_spend" });
  });
});

// ---------------------------------------------------------------------------
// release_hold (SPEC §7.7)
// ---------------------------------------------------------------------------

describe("backend §8: release_hold", () => {
  it("is registered on the dispatch table", () => {
    const backend = makeBackend();
    expect(typeof backend.release_hold).toBe("function");
  });

  it("forwards holdId to releaseUsageHold and returns the result", async () => {
    const backend = makeBackend();
    const releaseFn = (billingMod as unknown as { releaseUsageHold: ReturnType<typeof vi.fn> })
      .releaseUsageHold;
    releaseFn.mockResolvedValueOnce({ released: true, alreadyClosed: false });

    const out = await backend.release_hold({ holdId: "hold-1" });

    expect(out).toEqual({ released: true, alreadyClosed: false });
    expect(releaseFn).toHaveBeenCalledTimes(1);
    expect(releaseFn.mock.calls[0][0]).toBe(fakeDb);
    // Second arg is either the hold id directly or an args object — accept
    // either to avoid over-fitting to a call shape the impl hasn't committed
    // to yet.
    const second = releaseFn.mock.calls[0][1] as unknown;
    if (typeof second === "string") {
      expect(second).toBe("hold-1");
    } else {
      expect((second as { holdId: string }).holdId).toBe("hold-1");
    }
  });

  it("returns the lib's settled-state rejection unchanged", async () => {
    const backend = makeBackend();
    const releaseFn = (billingMod as unknown as { releaseUsageHold: ReturnType<typeof vi.fn> })
      .releaseUsageHold;
    releaseFn.mockResolvedValueOnce({ released: false, reason: "settled" });

    const out = await backend.release_hold({ holdId: "hold-1" });
    expect(out).toEqual({ released: false, reason: "settled" });
  });
});

// ---------------------------------------------------------------------------
// set_spend_caps (SPEC §7.8)
// ---------------------------------------------------------------------------

describe("backend §8: set_spend_caps", () => {
  it("is registered on the dispatch table", () => {
    const backend = makeBackend();
    expect(typeof backend.set_spend_caps).toBe("function");
  });

  it("forwards caps to setSpendCaps and returns the resulting cap state", async () => {
    const backend = makeBackend();
    const setCapsFn = vi.mocked(specialistsMod.setSpendCaps);
    setCapsFn.mockResolvedValueOnce({
      dailyCapCents: 100,
      monthlyCapCents: 1000,
      lifetimeCapCents: null,
    });

    const out = await backend.set_spend_caps({
      specialistId: "spec-1",
      dailyCapCents: 100,
      monthlyCapCents: 1000,
      lifetimeCapCents: null,
    });

    expect(out).toEqual({
      dailyCapCents: 100,
      monthlyCapCents: 1000,
      lifetimeCapCents: null,
    });
    expect(setCapsFn).toHaveBeenCalledTimes(1);
    expect(setCapsFn.mock.calls[0][0]).toBe(fakeDb);
    expect(setCapsFn.mock.calls[0][1]).toBe("spec-1");
    expect(setCapsFn.mock.calls[0][2]).toEqual({
      dailyCapCents: 100,
      monthlyCapCents: 1000,
      lifetimeCapCents: null,
    });
  });

  it("propagates SPECIALIST_NOT_FOUND from the lib", async () => {
    const backend = makeBackend();
    const setCapsFn = vi.mocked(specialistsMod.setSpendCaps);
    setCapsFn.mockRejectedValueOnce(new Error("SPECIALIST_NOT_FOUND"));

    await expect(
      backend.set_spend_caps({
        specialistId: "missing",
        dailyCapCents: 100,
      }),
    ).rejects.toThrow("SPECIALIST_NOT_FOUND");
  });
});

// ---------------------------------------------------------------------------
// create_agent (SPEC §6.2 agent route)
// ---------------------------------------------------------------------------

describe("backend §8: create_agent", () => {
  it("is registered on the dispatch table", () => {
    const backend = makeBackend();
    expect(typeof backend.create_agent).toBe("function");
  });

  it("forwards ownerId/label/expiresInSeconds and returns specialist + apiKey", async () => {
    const backend = makeBackend();
    const fn = vi.mocked(specialistsMod.createAgentSpecialist);
    const fakeSpecialist = {
      id: "agent-1",
      ownerId: "owner-1",
      auth0UserId: null,
      email: null,
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      walletAddress: null,
      disabledAt: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    };
    fn.mockResolvedValueOnce({ specialist: fakeSpecialist, apiKey: "eqk-fake" });

    const out = await backend.create_agent({
      ownerId: "owner-1",
      label: "delegate-A",
      expiresInSeconds: 3600,
    });

    expect(out).toEqual({ specialist: fakeSpecialist, apiKey: "eqk-fake" });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn.mock.calls[0][0]).toBe(fakeDb);
    const argObj = fn.mock.calls[0][1];
    expect(argObj.ownerId).toBe("owner-1");
    expect(argObj.label).toBe("delegate-A");
    expect(argObj.expiresInSeconds).toBe(3600);
  });

  it("propagates OWNER_NOT_FOUND from the lib", async () => {
    const backend = makeBackend();
    const fn = vi.mocked(specialistsMod.createAgentSpecialist);
    fn.mockRejectedValueOnce(new Error("OWNER_NOT_FOUND"));

    await expect(
      backend.create_agent({ ownerId: "missing-owner" }),
    ).rejects.toThrow("OWNER_NOT_FOUND");
  });
});

// ---------------------------------------------------------------------------
// disable_specialist (SPEC §6.2 disable route)
// ---------------------------------------------------------------------------

describe("backend §8: disable_specialist", () => {
  it("is registered on the dispatch table", () => {
    const backend = makeBackend();
    expect(typeof backend.disable_specialist).toBe("function");
  });

  it("forwards specialistId + reason to disableSpecialist and returns {specialist, already}", async () => {
    const backend = makeBackend();
    const fn = vi.mocked(specialistsMod.disableSpecialist);
    const fakeSpecialist = {
      id: "spec-1",
      ownerId: null,
      auth0UserId: "auth0|x",
      email: "u@e.co",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      walletAddress: null,
      disabledAt: new Date("2026-01-01T00:00:00Z"),
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    };
    fn.mockResolvedValueOnce({ specialist: fakeSpecialist, already: false });

    const out = await backend.disable_specialist({
      specialistId: "spec-1",
      reason: "fraud review",
    });

    expect(out).toEqual({ specialist: fakeSpecialist, already: false });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn.mock.calls[0][0]).toBe(fakeDb);
    expect(fn.mock.calls[0][1]).toBe("spec-1");
    expect(fn.mock.calls[0][2]).toBe("fraud review");
  });

  it("throws when the lib returns null (specialist missing)", async () => {
    const backend = makeBackend();
    const fn = vi.mocked(specialistsMod.disableSpecialist);
    fn.mockResolvedValueOnce(null);

    await expect(
      backend.disable_specialist({ specialistId: "missing" }),
    ).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// enable_specialist (SPEC §6.2 enable route)
// ---------------------------------------------------------------------------

describe("backend §8: enable_specialist", () => {
  it("is registered on the dispatch table", () => {
    const backend = makeBackend();
    expect(typeof backend.enable_specialist).toBe("function");
  });

  it("forwards specialistId + reason to enableSpecialist and returns {specialist, already}", async () => {
    const backend = makeBackend();
    const fn = vi.mocked(specialistsMod.enableSpecialist);
    const fakeSpecialist = {
      id: "spec-1",
      ownerId: null,
      auth0UserId: "auth0|x",
      email: "u@e.co",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      walletAddress: null,
      disabledAt: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    };
    fn.mockResolvedValueOnce({ specialist: fakeSpecialist, already: true });

    const out = await backend.enable_specialist({
      specialistId: "spec-1",
      reason: "review cleared",
    });

    expect(out).toEqual({ specialist: fakeSpecialist, already: true });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn.mock.calls[0][0]).toBe(fakeDb);
    expect(fn.mock.calls[0][1]).toBe("spec-1");
    expect(fn.mock.calls[0][2]).toBe("review cleared");
  });

  it("throws when the lib returns null (specialist missing)", async () => {
    const backend = makeBackend();
    const fn = vi.mocked(specialistsMod.enableSpecialist);
    fn.mockResolvedValueOnce(null);

    await expect(
      backend.enable_specialist({ specialistId: "missing" }),
    ).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// list_audit_events (SPEC §6.2 audit route)
// ---------------------------------------------------------------------------

describe("backend §8: list_audit_events", () => {
  it("is registered on the dispatch table", () => {
    const backend = makeBackend();
    expect(typeof backend.list_audit_events).toBe("function");
  });

  it("forwards options to listAuditEvents and returns {events, nextBefore}", async () => {
    const backend = makeBackend();
    const fn = vi.mocked(auditMod.listAuditEvents);
    const fakeEvents = [
      {
        id: "ev-1",
        eventType: "key.issued",
        actorSpecialistId: "spec-1",
        targetSpecialistId: "spec-1",
        metadata: { key_id: "k1", key_prefix: "eqk-Ab", label: "default" },
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
    ];
    fn.mockResolvedValueOnce({ events: fakeEvents, nextBefore: null });

    const out = await backend.list_audit_events({
      specialistId: "spec-1",
      limit: 25,
      before: "2026-02-01T00:00:00Z",
      eventTypes: ["key.issued", "key.revoked"],
    });

    expect(out).toEqual({ events: fakeEvents, nextBefore: null });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn.mock.calls[0][0]).toBe(fakeDb);
    const opts = fn.mock.calls[0][1];
    expect(opts.specialistId).toBe("spec-1");
    expect(opts.limit).toBe(25);
    expect(opts.before).toBe("2026-02-01T00:00:00Z");
    expect(opts.eventTypes).toEqual(["key.issued", "key.revoked"]);
  });

  it("propagates lib errors (e.g. DB failure)", async () => {
    const backend = makeBackend();
    const fn = vi.mocked(auditMod.listAuditEvents);
    fn.mockRejectedValueOnce(new Error("DB unavailable"));

    await expect(
      backend.list_audit_events({ specialistId: "spec-1" }),
    ).rejects.toThrow("DB unavailable");
  });
});
