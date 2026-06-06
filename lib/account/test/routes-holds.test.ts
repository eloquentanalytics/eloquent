/**
 * routes-holds.test.ts — HTTP coverage for SPEC §6.4 hold routes:
 *
 *   POST /api/billing/holds                    (place)   SPEC §7.5
 *   POST /api/billing/holds/:id/settle         (settle)  SPEC §7.6
 *   POST /api/billing/holds/:id/release        (release) SPEC §7.7
 *
 * These routes do NOT yet exist in `src/routes/billing.ts` (Audit F1) AND the
 * lib functions they wrap (`placeHold`, `settleHold`, `releaseHold` in
 * `src/lib/billing.ts`) are NOT yet implemented either. These tests are RED
 * on both fronts intentionally — the follow-up commits add the lib functions,
 * then the routes.
 *
 * Mirror the gate-open/gate-closed pattern in `routes-billing.test.ts`. The
 * three routes are internal-gate-only per SPEC §6.4 (they mutate money on
 * behalf of any specialist).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash, createHmac } from "node:crypto";

// ---- Mocks ----------------------------------------------------------------

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token !== "string" || !token.startsWith("eqk-valid-")) return null;
    return { specialistId: "spec-id-1", email: "u@e.co" };
  }),
}));

vi.mock("../src/lib/billing.js", () => ({
  // Existing exports (kept here so importing the routes module still resolves).
  getEffectiveBalance: vi.fn(),
  recordUsageEvent: vi.fn(),
  createCreditGrant: vi.fn(),
  ensureStripeCustomer: vi.fn(),
  // NEW (per SPEC §7.5/§7.6/§7.7). The src commit will export these.
  placeHold: vi.fn(),
  settleHold: vi.fn(),
  releaseHold: vi.fn(),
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

const VALID_BEARER = "eqk-valid-xxx";

// --- Internal-gate helpers (mirror routes-billing.test.ts) -----------------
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

/** Drive a signed POST through the open gate. */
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

/**
 * Drive a signed POST through the open gate with an INVALID signature, to
 * exercise the gate's "bad signature" branch.
 */
async function signedPostBadSig(
  app: ReturnType<typeof buildApp>,
  path: string,
  body: unknown,
): Promise<Response> {
  const rawBody = body === undefined ? "" : JSON.stringify(body);
  const t = Date.now();
  const badSig = sign("not-the-real-canonical-string");
  return app.fetch(
    new Request(`http://localhost:3000${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
        "X-Account-Internal-Auth": authHeader(t, badSig),
      },
      body: rawBody || undefined,
    }),
    envWithIp(ALLOWED_IP),
  );
}

// ---------------------------------------------------------------------------
// POST /api/billing/holds — Place a hold (SPEC §6.4 + §7.5)
// ---------------------------------------------------------------------------

describe("POST /api/billing/holds (SPEC §6.4 + §7.5)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/holds", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        specialist_id: "spec-id-1",
        cost_mills: 1000,
        identifier: "hold-1",
      }),
    });
    expect(res.status).toBe(401);
    expect(billingMock.placeHold).not.toHaveBeenCalled();
  });

  it("503 when the internal gate is unconfigured (default in _setup)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/holds", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        specialist_id: "spec-id-1",
        cost_mills: 1000,
        identifier: "hold-1",
      }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Internal gate not configured" });
    expect(billingMock.placeHold).not.toHaveBeenCalled();
  });

  it("403 when the internal-gate signature is invalid", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPostBadSig(app, "/api/billing/holds", {
      specialist_id: "spec-id-1",
      cost_mills: 1000,
      identifier: "hold-1",
    });
    expect(res.status).toBe(403);
    expect(billingMock.placeHold).not.toHaveBeenCalled();
  });

  it("200 {placed:true, hold_id, expires_at} on the happy path", async () => {
    (billingMock.placeHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        placed: true,
        holdId: "hold-uuid-1",
        expiresAt: new Date("2026-06-06T00:05:00Z"),
      });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds", {
      specialist_id: "spec-id-1",
      cost_mills: 1000,
      identifier: "hold-1",
      ttl_seconds: 300,
    });
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      placed: true,
      hold_id: "hold-uuid-1",
    });
    expect(body.expires_at).toBeTruthy();
    expect(billingMock.placeHold).toHaveBeenCalledTimes(1);
  });

  it("200 {placed:false, reason:duplicate, hold_id} when the identifier matches an active hold (SPEC §7.5 idempotency)", async () => {
    (billingMock.placeHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        placed: false,
        reason: "duplicate",
        holdId: "hold-uuid-existing",
        expiresAt: new Date("2026-06-06T00:05:00Z"),
      });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds", {
      specialist_id: "spec-id-1",
      cost_mills: 1000,
      identifier: "hold-already-placed",
    });
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      placed: false,
      reason: "duplicate",
      hold_id: "hold-uuid-existing",
    });
    expect(body.expires_at).toBeTruthy();
  });

  it("409 {placed:false, reason:insufficient_balance} when balance < cost (SPEC §7.5 step 4)", async () => {
    (billingMock.placeHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ placed: false, reason: "insufficient_balance" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds", {
      specialist_id: "spec-id-1",
      cost_mills: 1_000_000,
      identifier: "hold-broke",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ placed: false, reason: "insufficient_balance" });
  });

  it("409 {placed:false, reason:cap_exceeded, cap:daily} when a per-actor cap is hit (SPEC §7.5 step 3)", async () => {
    (billingMock.placeHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ placed: false, reason: "cap_exceeded", cap: "daily" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds", {
      specialist_id: "spec-id-1",
      cost_mills: 50_000,
      identifier: "hold-cap",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      placed: false,
      reason: "cap_exceeded",
      cap: "daily",
    });
  });

  it("409 {placed:false, reason:identifier_closed} when the identifier already resolved to a closed hold (SPEC §7.5 step 2)", async () => {
    (billingMock.placeHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ placed: false, reason: "identifier_closed" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds", {
      specialist_id: "spec-id-1",
      cost_mills: 1000,
      identifier: "hold-already-settled",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ placed: false, reason: "identifier_closed" });
  });

  it("400 when required fields are missing (route validation)", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds", {
      specialist_id: "spec-id-1",
      // cost_mills missing
      identifier: "hold-bad",
    });
    expect(res.status).toBe(400);
    expect(billingMock.placeHold).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST /api/billing/holds/:id/settle — Settle a hold (SPEC §6.4 + §7.6)
// ---------------------------------------------------------------------------

describe("POST /api/billing/holds/:id/settle (SPEC §6.4 + §7.6)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/holds/hold-1/settle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: "evt-1" }),
    });
    expect(res.status).toBe(401);
    expect(billingMock.settleHold).not.toHaveBeenCalled();
  });

  it("503 when the internal gate is unconfigured", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/holds/hold-1/settle", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ identifier: "evt-1", final_cost_mills: 500 }),
    });
    expect(res.status).toBe(503);
    expect(billingMock.settleHold).not.toHaveBeenCalled();
  });

  it("200 {settled:true, event_id, refunded_mills} on the happy path", async () => {
    (billingMock.settleHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        settled: true,
        eventId: "evt-uuid-1",
        refundedMills: 200,
      });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-1/settle", {
      identifier: "evt-1",
      final_cost_mills: 800,
      metadata: { poll_id: "p1" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      settled: true,
      event_id: "evt-uuid-1",
      refunded_mills: 200,
    });
    expect(billingMock.settleHold).toHaveBeenCalledTimes(1);
  });

  it("200 with final_cost_mills == hold.cost_mills (refunded_mills:0 — full settle)", async () => {
    (billingMock.settleHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        settled: true,
        eventId: "evt-uuid-full",
        refundedMills: 0,
      });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-1/settle", {
      identifier: "evt-full",
      final_cost_mills: 1000,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      settled: true,
      event_id: "evt-uuid-full",
      refunded_mills: 0,
    });
  });

  it("409 {settled:false, reason:over_spend} when final_cost_mills > hold.cost_mills (SPEC §7.6 step 3)", async () => {
    // SPEC §7.6 step 3 rejects over-spend rather than clamping — callers
    // needing more must place a new hold.
    (billingMock.settleHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ settled: false, reason: "over_spend" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-1/settle", {
      identifier: "evt-over",
      final_cost_mills: 9999,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ settled: false, reason: "over_spend" });
  });

  it("404 when the hold id is unknown", async () => {
    (billingMock.settleHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ settled: false, reason: "not_found" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-missing/settle", {
      identifier: "evt-missing",
    });
    expect(res.status).toBe(404);
    expect(billingMock.settleHold).toHaveBeenCalledTimes(1);
  });

  it("409 {settled:false, reason:settled} when the hold is already settled", async () => {
    (billingMock.settleHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ settled: false, reason: "settled" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-1/settle", {
      identifier: "evt-twice",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ settled: false, reason: "settled" });
  });

  it("409 {settled:false, reason:released} when the hold was already released", async () => {
    (billingMock.settleHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ settled: false, reason: "released" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-1/settle", {
      identifier: "evt-after-release",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ settled: false, reason: "released" });
  });

  it("409 {settled:false, reason:expired} when the hold's TTL has elapsed", async () => {
    (billingMock.settleHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ settled: false, reason: "expired" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-1/settle", {
      identifier: "evt-late",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ settled: false, reason: "expired" });
  });

  it("409 {settled:false, reason:duplicate_event_identifier} when the event identifier already exists (SPEC §7.6 step 4)", async () => {
    // SPEC §7.6 step 4 explicitly rejects when the eventIdentifier collides
    // with an existing usage_events row — the caller picked a clashing id.
    // Per §6.4 the error surfaces as 409.
    (billingMock.settleHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ settled: false, reason: "duplicate_event_identifier" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-1/settle", {
      identifier: "evt-already-used",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      settled: false,
      reason: "duplicate_event_identifier",
    });
  });

  it("400 when the identifier body field is missing", async () => {
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-1/settle", {
      // identifier missing
      final_cost_mills: 100,
    });
    expect(res.status).toBe(400);
    expect(billingMock.settleHold).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST /api/billing/holds/:id/release — Release a hold (SPEC §6.4 + §7.7)
// ---------------------------------------------------------------------------

describe("POST /api/billing/holds/:id/release (SPEC §6.4 + §7.7)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/holds/hold-1/release", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expect(billingMock.releaseHold).not.toHaveBeenCalled();
  });

  it("503 when the internal gate is unconfigured", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/billing/holds/hold-1/release", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(res.status).toBe(503);
    expect(billingMock.releaseHold).not.toHaveBeenCalled();
  });

  it("200 {released:true, already_closed:false} on the happy path — closes the hold without spend", async () => {
    (billingMock.releaseHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ released: true, alreadyClosed: false });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-1/release", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ released: true, already_closed: false });
    expect(billingMock.releaseHold).toHaveBeenCalledTimes(1);
  });

  it("200 {released:true, already_closed:true} on idempotent re-release (SPEC §7.7 step 3)", async () => {
    (billingMock.releaseHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ released: true, alreadyClosed: true });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-1/release", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ released: true, already_closed: true });
  });

  it("200 {released:true, already_closed:true} when the hold's TTL has elapsed (expired == already closed per §7.7 step 3)", async () => {
    (billingMock.releaseHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ released: true, alreadyClosed: true });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-expired/release", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ released: true, already_closed: true });
  });

  it("409 {released:false, reason:settled} when the hold was already settled (SPEC §7.7 step 2 — terminal)", async () => {
    (billingMock.releaseHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ released: false, reason: "settled" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-uuid-settled/release", {});
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ released: false, reason: "settled" });
  });

  it("404 when the hold id is unknown (SPEC §7.7 step 1)", async () => {
    (billingMock.releaseHold as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ released: false, reason: "not_found" });
    const app = buildAppWithOpenGate();
    const res = await signedPost(app, "/api/billing/holds/hold-missing/release", {});
    expect(res.status).toBe(404);
    expect(billingMock.releaseHold).toHaveBeenCalledTimes(1);
  });
});
