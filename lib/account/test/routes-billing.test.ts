/**
 * routes-billing.test.ts — HTTP coverage for SPEC §6.4 billing routes
 * EXCLUDING /api/billing/holds/* (those endpoints don't exist yet — F1 D1
 * gap — and will get their own test file once Chunk B lands).
 *
 * Covered:
 *   POST /api/billing/ensure-customer   (internal gate)
 *   POST /api/billing/meter             (internal gate)
 *   POST /api/billing/credit            (internal gate)
 *   GET  /api/billing/balance/:id       (owner only)
 *
 * The `_setup.ts` `buildApp` leaves the internal gate UNCONFIGURED (empty
 * `internalSecret` + `internalIpAllowlist`), so the three internal-gated
 * routes return 503 by default per SPEC §5.4 step 5. We exercise both the
 * "gate-closed" branch (default) and the "happy path" branch (the gate is
 * mounted ahead of the route body but we drive the body by configuring an
 * open gate, signing a request, and posting from the allowlisted source IP).
 *
 * For the balance route, the route handler short-circuits 404 when
 * `getSpecialistById` returns null and otherwise hands off to
 * `getEffectiveBalance`. The owner-vs-agent unification (SPEC §7.2) lives
 * INSIDE `getEffectiveBalance`'s private `resolveBillingRootRow`, so the
 * "agent-querying-via-self-returns-owner-pool" assertion here just confirms
 * the HTTP layer passes the URL :id through to the lib unchanged — the
 * unification correctness is asserted at the unit-test layer.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type postgres from "postgres";
import { createHash, createHmac } from "node:crypto";

// ---- Mocks ----------------------------------------------------------------

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token !== "string" || !token.startsWith("eqk-valid-")) return null;
    return { specialistId: "spec-id-1", email: "u@e.co" };
  }),
}));

vi.mock("../src/lib/billing.js", () => ({
  ensureStripeCustomer: vi.fn(async () => "cus_test_123"),
  recordUsageEvent: vi.fn(async () => ({ recorded: true, eventId: "evt-1" })),
  createCreditGrant: vi.fn(async () => ({ granted: true, grantId: "grant-1" })),
  getEffectiveBalance: vi.fn(async (_db: unknown, _specialistId: string) => ({
    balanceCents: 1234,
    usageCents: 56,
    heldCents: 78,
  })),
}));

vi.mock("../src/lib/specialists.js", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/specialists.js")>(
    "../src/lib/specialists.js",
  );
  return {
    ...actual,
    upsertSpecialist: vi.fn(async () => ({
      specialist: { id: "spec-id-1", email: "u@e.co" },
      isNew: false,
    })),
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
    resolveBillingRoot: vi.fn(async (_db: unknown, id: string) => id),
  };
});

import { buildApp, fetchApp } from "./_setup.js";
import * as billingMock from "../src/lib/billing.js";
import * as specialistsMock from "../src/lib/specialists.js";

const VALID_BEARER = "eqk-valid-xxx";

// --- Internal-gate helpers (mirror unit/internal-gate.test.ts) ------------
const ALLOWED_IP = "10.0.0.1";
const ALLOWLIST = "10.0.0.0/24";
const INTERNAL_SECRET = "internal-gate-test-secret-xxxxxxxx";

function canonicalize(method: string, pathWithQuery: string, rawBody: string, tMs: number): string {
  const bodyHash = createHash("sha256").update(rawBody).digest("hex");
  return `${method.toUpperCase()}\n${pathWithQuery}\n${bodyHash}\n${tMs}`;
}
function sign(canonical: string, secret: string = INTERNAL_SECRET): string {
  return createHmac("sha256", secret).update(canonical).digest("hex");
}
function authHeader(t: number, sig: string): string {
  return `t=${t},sig=${sig}`;
}
function envWithIp(ip: string): unknown {
  return { incoming: { socket: { remoteAddress: ip } } };
}

/** Build the app with the internal gate CONFIGURED (open for tests). */
function buildAppWithOpenGate(overrides: Parameters<typeof buildApp>[0] = {}) {
  return buildApp({
    internalIpAllowlist: ALLOWLIST,
    internalSecret: INTERNAL_SECRET,
    internalClockSkewSeconds: 60,
    internalTrustProxy: false,
    ...overrides,
  });
}

/**
 * Drive a signed POST through the open gate.
 */
async function signedPost(
  app: ReturnType<typeof buildApp>,
  path: string,
  body: unknown,
  bearer = VALID_BEARER,
): Promise<Response> {
  const rawBody = body === undefined ? "" : JSON.stringify(body);
  const t = Date.now();
  const canonical = canonicalize("POST", path, rawBody, t);
  const sig = sign(canonical);
  return app.fetch(
    new Request(`http://localhost:3000${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
        "X-Account-Internal-Auth": authHeader(t, sig),
      },
      body: rawBody || undefined,
    }),
    envWithIp(ALLOWED_IP),
  );
}

describe("POST /api/billing/ensure-customer (SPEC §6.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The internal-gate denial path logs a warn line; silence it.
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/ensure-customer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ specialist_id: "spec-id-1", email: "u@e.co" }),
    });
    expect(res.status).toBe(401);
  });

  it("503 when the internal gate is unconfigured (default in _setup)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/ensure-customer", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ specialist_id: "spec-id-1", email: "u@e.co" }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Internal gate not configured" });
    expect(billingMock.ensureStripeCustomer).not.toHaveBeenCalled();
  });

  it("200 + stripe_customer_id on the happy path through a signed open gate", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/ensure-customer", {
      specialist_id: "spec-id-1",
      email: "u@e.co",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stripe_customer_id: "cus_test_123" });
    expect(billingMock.ensureStripeCustomer).toHaveBeenCalledTimes(1);
  });

  it("400 when specialist_id or email is missing (still after gate)", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/ensure-customer", { specialist_id: "spec-id-1" });
    expect(res.status).toBe(400);
    expect(billingMock.ensureStripeCustomer).not.toHaveBeenCalled();
  });
});

describe("POST /api/billing/meter (SPEC §6.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/meter", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ specialist_id: "spec-id-1", cost_mills: 1, identifier: "x" }),
    });
    expect(res.status).toBe(401);
  });

  it("503 when the internal gate is unconfigured", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/meter", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ specialist_id: "spec-id-1", cost_mills: 100, identifier: "evt-1" }),
    });
    expect(res.status).toBe(503);
    expect(billingMock.recordUsageEvent).not.toHaveBeenCalled();
  });

  it("200 {recorded:true} on the happy path through a signed open gate", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/meter", {
      specialist_id: "spec-id-1",
      cost_mills: 100,
      identifier: "evt-1",
      metadata: { poll: "p1" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recorded: true });
    expect(billingMock.recordUsageEvent).toHaveBeenCalledTimes(1);
  });

  it("200 {recorded:false,reason:duplicate} when the lib reports an idempotency hit", async () => {
    (billingMock.recordUsageEvent as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ recorded: false, reason: "duplicate" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/meter", {
      specialist_id: "spec-id-1",
      cost_mills: 100,
      identifier: "evt-dup",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recorded: false, reason: "duplicate" });
  });

  it("409 {reason:insufficient_balance} when the lib reports it", async () => {
    (billingMock.recordUsageEvent as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ recorded: false, reason: "insufficient_balance" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/meter", {
      specialist_id: "spec-id-1",
      cost_mills: 100,
      identifier: "evt-broke",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ recorded: false, reason: "insufficient_balance" });
  });

  it("409 {reason:cap_exceeded,cap:daily} when the lib reports a cap-rejected event", async () => {
    (billingMock.recordUsageEvent as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ recorded: false, reason: "cap_exceeded", cap: "daily" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/meter", {
      specialist_id: "spec-id-1",
      cost_mills: 100,
      identifier: "evt-cap",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ recorded: false, reason: "cap_exceeded", cap: "daily" });
  });

  it("400 when cost_mills is negative (route validation)", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/meter", {
      specialist_id: "spec-id-1",
      cost_mills: -1,
      identifier: "evt-bad",
    });
    expect(res.status).toBe(400);
    expect(billingMock.recordUsageEvent).not.toHaveBeenCalled();
  });
});

describe("POST /api/billing/credit (SPEC §6.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/credit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ specialist_id: "spec-id-1", amount_cents: 100, idempotency_key: "k1" }),
    });
    expect(res.status).toBe(401);
  });

  it("503 when the internal gate is unconfigured", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/credit", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ specialist_id: "spec-id-1", amount_cents: 100, idempotency_key: "k1" }),
    });
    expect(res.status).toBe(503);
    expect(billingMock.createCreditGrant).not.toHaveBeenCalled();
  });

  it("200 {granted:true, grant_id} on the happy path through a signed open gate", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/credit", {
      specialist_id: "spec-id-1",
      amount_cents: 500,
      idempotency_key: "k-happy",
      category: "promotional",
      source: "welcome",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ granted: true, grant_id: "grant-1" });
    expect(billingMock.createCreditGrant).toHaveBeenCalledTimes(1);
  });

  it("200 {granted:false, reason:duplicate, grant_id} on idempotency-key collision", async () => {
    (billingMock.createCreditGrant as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ granted: false, reason: "duplicate", grantId: "grant-existing" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/credit", {
      specialist_id: "spec-id-1",
      amount_cents: 500,
      idempotency_key: "k-dup",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ granted: false, reason: "duplicate", grant_id: "grant-existing" });
  });

  it("400 {error:sign mismatch} when the lib reports a sign mismatch", async () => {
    (billingMock.createCreditGrant as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ granted: false, reason: "sign_mismatch" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/credit", {
      specialist_id: "spec-id-1",
      amount_cents: 100, // paid + non-positive would be a sign mismatch — the lib decides
      idempotency_key: "k-sign",
      category: "reversal",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "sign mismatch" });
  });

  it("400 when required fields are missing (route validation)", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/credit", {
      specialist_id: "spec-id-1",
      // amount_cents missing
      idempotency_key: "k-missing",
    });
    expect(res.status).toBe(400);
    expect(billingMock.createCreditGrant).not.toHaveBeenCalled();
  });
});

describe("GET /api/billing/balance/:id (SPEC §6.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/balance/spec-id-1");
    expect(res.status).toBe(401);
  });

  it("200 + balance shape on the self-query happy path", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/balance/spec-id-1", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body).toEqual({
      balance_cents: 1234,
      balance: "$12.34",
      usage_cents: 56,
      held_cents: 78,
    });
    expect(billingMock.getEffectiveBalance).toHaveBeenCalledWith(expect.anything(), "spec-id-1");
  });

  it("404 when the specialist row does not exist", async () => {
    (specialistsMock.getSpecialistById as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(null);
    // requireOwner still passes when target === caller, so use spec-id-1 to
    // bypass authorization and let the route's own 404 fire.
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/balance/spec-id-1", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Specialist not found" });
    expect(billingMock.getEffectiveBalance).not.toHaveBeenCalled();
  });

  it("403 when querying another account's balance (requireOwner refuses)", async () => {
    // Caller spec-id-1; target spec-id-2 reports an owner that is not the caller.
    const db = vi.fn(async () => [{ owner_id: "spec-id-other" }]) as unknown as postgres.Sql;
    const app = buildApp({ db });
    const res = await fetchApp(app, "/api/billing/balance/spec-id-2", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(403);
    expect(billingMock.getEffectiveBalance).not.toHaveBeenCalled();
  });

  it("200 when an OWNER queries their own AGENT's balance (URL :id is the agent id)", async () => {
    // Caller is spec-id-1 (an owner); target is agent-1 whose owner_id is
    // spec-id-1. requireOwner admits this. The HTTP layer forwards the
    // URL :id (agent-1) straight to getEffectiveBalance — the owner-vs-agent
    // unification per §7.2 happens INSIDE that function. Here we verify the
    // route passes the agent id through; the unit test verifies the lib
    // resolves it to the owner's pool.
    const db = vi.fn(async () => [{ owner_id: "spec-id-1" }]) as unknown as postgres.Sql;
    const app = buildApp({ db });
    const res = await fetchApp(app, "/api/billing/balance/agent-1", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    // The numbers come from the mock — what matters is the route invoked
    // getEffectiveBalance with the agent id (the lib does the rest).
    expect(body).toMatchObject({ balance_cents: 1234, balance: "$12.34" });
    expect(billingMock.getEffectiveBalance).toHaveBeenCalledWith(expect.anything(), "agent-1");
  });
});
