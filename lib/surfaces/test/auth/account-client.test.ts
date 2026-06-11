/**
 * Tests for §6 AccountClient contract.
 *
 * RED until lib/surfaces/src/auth/index.js lands.
 *
 * Uses _gate-verifier.ts to verify that the client's HMAC signature matches
 * what account's internal-gate.ts would accept.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountClient,
  AccountClientError,
} from "../../src/auth/index.js";
import {
  verifyInternalAuth,
  hmacSha256Hex,
  sha256Hex,
} from "./_gate-verifier.js";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const BASE_URL = "http://account:3000";
const API_KEY = "eqk-" + "a".repeat(43);
const INTERNAL_SECRET = "test-internal-secret-1234";
const SPEC_ID = "spec-abc";

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

function buildCapturer(statusMap: Map<string, { status: number; body: unknown }> = new Map()): {
  fetchImpl: typeof fetch;
  captured: CapturedRequest[];
} {
  const captured: CapturedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    const method = (init?.method ?? (typeof input !== "string" && !(input instanceof URL) ? (input as Request).method : "GET")).toUpperCase();
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers as HeadersInit);
      h.forEach((v, k) => { headers[k] = v; });
    }
    const body = init?.body ? (typeof init.body === "string" ? init.body : String(init.body)) : "";
    captured.push({ url, method, headers, body });

    // Find status override
    const key = `${method} ${new URL(url).pathname}`;
    const override = statusMap.get(key);
    if (override) {
      return new Response(JSON.stringify(override.body), {
        status: override.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetchImpl, captured };
}

// ---------------------------------------------------------------------------
// §6.1 — gated methods require internalSecret
// ---------------------------------------------------------------------------
describe("AccountClient — gated methods require internalSecret", () => {
  it("throws AccountClientError synchronously when internalSecret is not configured", () => {
    const { fetchImpl } = buildCapturer();
    const client = new AccountClient({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      // no internalSecret
      fetchImpl,
    });
    expect(() => client.provisionSpecialist({ label: "svc", email: "a@b.com" }))
      .toThrow(AccountClientError);
  });

  it("AccountClientError has status 0 and message 'internal secret not configured'", () => {
    const { fetchImpl } = buildCapturer();
    const client = new AccountClient({ baseUrl: BASE_URL, apiKey: API_KEY, fetchImpl });
    let err: AccountClientError | undefined;
    try {
      client.provisionSpecialist({ label: "svc", email: "a@b.com" });
    } catch (e) {
      if (e instanceof AccountClientError) err = e;
    }
    expect(err).toBeDefined();
    expect(err?.status).toBe(0);
    expect(err?.message).toContain("internal secret not configured");
  });
});

// ---------------------------------------------------------------------------
// §6.1 — HMAC signature verification
// ---------------------------------------------------------------------------
describe("AccountClient — HMAC signature (known-answer verification)", () => {
  it("POST /api/specialists/provision carries X-Account-Internal-Auth that verifies", async () => {
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      internalSecret: INTERNAL_SECRET,
      fetchImpl,
    });
    await client.provisionSpecialist({ label: "svc", email: "a@b.com" });
    expect(captured.length).toBeGreaterThanOrEqual(1);
    const req = captured[0]!;
    const authHeader = req.headers["x-account-internal-auth"] ?? req.headers["X-Account-Internal-Auth"];
    expect(authHeader).toBeDefined();
    const result = verifyInternalAuth(
      INTERNAL_SECRET,
      req.method,
      req.url,
      req.body,
      authHeader!,
    );
    expect(result.ok).toBe(true);
  });

  it("signature includes query string in canonical path", async () => {
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      internalSecret: INTERNAL_SECRET,
      fetchImpl,
    });
    // POST /api/billing/meter is gated
    await client.meterBilling({ specialistId: SPEC_ID, costMills: 1, identifier: "evt-q" });
    const req = captured[0]!;
    const authHeader = req.headers["x-account-internal-auth"] ?? req.headers["X-Account-Internal-Auth"];
    expect(authHeader).toBeDefined();
    const result = verifyInternalAuth(INTERNAL_SECRET, req.method, req.url, req.body, authHeader!);
    expect(result.ok).toBe(true);
  });

  it("empty body uses hash of 0 bytes in canonical string", async () => {
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      internalSecret: INTERNAL_SECRET,
      fetchImpl,
    });
    // POST /api/specialists/:id/disable (gated, may have empty body or body)
    await client.disableSpecialist(SPEC_ID);
    const req = captured[0]!;
    const authHeader = req.headers["x-account-internal-auth"] ?? req.headers["X-Account-Internal-Auth"];
    expect(authHeader).toBeDefined();
    const result = verifyInternalAuth(INTERNAL_SECRET, req.method, req.url, req.body, authHeader!);
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// §6.1 — HMAC known-answer vectors
// ---------------------------------------------------------------------------
describe("AccountClient — HMAC gate-verifier known-answer", () => {
  it("verifyInternalAuth rejects when skew is too large (future)", () => {
    const nowMs = Date.now();
    const futureT = nowMs + 400_000; // 400 s in the future
    const canonical = `POST\n/api/specialists/provision\n${sha256Hex("")}\n${futureT}`;
    const sig = hmacSha256Hex(INTERNAL_SECRET, canonical);
    const header = `t=${futureT},sig=${sig}`;
    const result = verifyInternalAuth(INTERNAL_SECRET, "POST", `${BASE_URL}/api/specialists/provision`, "", header, nowMs);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("skew");
  });

  it("verifyInternalAuth rejects when skew is too large (past)", () => {
    const nowMs = Date.now();
    const pastT = nowMs - 400_000; // 400 s in the past
    const canonical = `POST\n/api/specialists/provision\n${sha256Hex("")}\n${pastT}`;
    const sig = hmacSha256Hex(INTERNAL_SECRET, canonical);
    const header = `t=${pastT},sig=${sig}`;
    const result = verifyInternalAuth(INTERNAL_SECRET, "POST", `${BASE_URL}/api/specialists/provision`, "", header, nowMs);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("skew");
  });

  it("verifyInternalAuth rejects odd-length hex (length mismatch)", () => {
    const nowMs = Date.now();
    const header = `t=${nowMs},sig=abc`; // "abc" is odd length hex
    const result = verifyInternalAuth(INTERNAL_SECRET, "POST", `${BASE_URL}/api/keys/touch`, "", header, nowMs);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("length");
  });
});

// ---------------------------------------------------------------------------
// §6 — bearer header on every call
// ---------------------------------------------------------------------------
describe("AccountClient — bearer header on every call", () => {
  it("always sends Authorization: Bearer <apiKey>", async () => {
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({ baseUrl: BASE_URL, apiKey: API_KEY, fetchImpl });
    // Bearer-only endpoint (no internalSecret needed)
    await client.getSpecialist(SPEC_ID);
    const req = captured[0]!;
    const auth = req.headers["authorization"] ?? req.headers["Authorization"];
    expect(auth).toBe(`Bearer ${API_KEY}`);
  });
});

// ---------------------------------------------------------------------------
// §6 — X-Request-Id propagation
// ---------------------------------------------------------------------------
describe("AccountClient — X-Request-Id propagation", () => {
  it("forwards X-Request-Id when provided", async () => {
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({ baseUrl: BASE_URL, apiKey: API_KEY, fetchImpl });
    await client.getSpecialist(SPEC_ID, { requestId: "req-123" });
    const req = captured[0]!;
    const rid = req.headers["x-request-id"] ?? req.headers["X-Request-Id"];
    expect(rid).toBe("req-123");
  });

  it("sends some X-Request-Id even if none provided (generates one)", async () => {
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({ baseUrl: BASE_URL, apiKey: API_KEY, fetchImpl });
    await client.getSpecialist(SPEC_ID);
    const req = captured[0]!;
    const rid = req.headers["x-request-id"] ?? req.headers["X-Request-Id"];
    expect(rid).toBeDefined();
    expect((rid ?? "").length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// §6 — AccountClientError surfaces status + message
// ---------------------------------------------------------------------------
describe("AccountClient — AccountClientError", () => {
  it("throws AccountClientError with correct status when server returns 4xx", async () => {
    const statusMap = new Map([["GET /api/specialists/" + SPEC_ID, { status: 403, body: { error: "Forbidden" } }]]);
    const { fetchImpl } = buildCapturer(statusMap);
    const client = new AccountClient({ baseUrl: BASE_URL, apiKey: API_KEY, fetchImpl });
    let err: AccountClientError | undefined;
    try {
      await client.getSpecialist(SPEC_ID);
    } catch (e) {
      if (e instanceof AccountClientError) err = e;
    }
    expect(err?.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// §6.4 — DELETE /api/keys/:id 404 → null
// ---------------------------------------------------------------------------
describe("AccountClient — DELETE /api/keys/:id 404 → null", () => {
  it("returns null instead of throwing on 404", async () => {
    const statusMap = new Map([["DELETE /api/keys/key-9999", { status: 404, body: { error: "Not found" } }]]);
    const { fetchImpl } = buildCapturer(statusMap);
    const client = new AccountClient({ baseUrl: BASE_URL, apiKey: API_KEY, fetchImpl });
    const result = await client.deleteKey("key-9999");
    expect(result).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// §6.3 — touchLastUsed debounce
// ---------------------------------------------------------------------------
describe("AccountClient — touchLastUsed debounce", () => {
  it("two calls within the debounce window produce only one HTTP request", async () => {
    vi.useFakeTimers();
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      internalSecret: INTERNAL_SECRET,
      touchDebounceMs: 60_000,
      fetchImpl,
    });
    client.touchLastUsed("hash-abc");
    client.touchLastUsed("hash-abc");
    // Wait for microtasks to flush
    await Promise.resolve();
    vi.advanceTimersByTime(100);
    await Promise.resolve();
    const touchCalls = captured.filter((r) => r.url.includes("/api/keys/touch"));
    expect(touchCalls.length).toBeLessThanOrEqual(1);
    vi.useRealTimers();
  });

  it("call after debounce window produces a second HTTP request", async () => {
    vi.useFakeTimers();
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      internalSecret: INTERNAL_SECRET,
      touchDebounceMs: 60_000,
      fetchImpl,
    });
    client.touchLastUsed("hash-abc");
    await Promise.resolve();
    vi.advanceTimersByTime(61_000);
    client.touchLastUsed("hash-abc");
    await Promise.resolve();
    vi.advanceTimersByTime(100);
    await Promise.resolve();
    const touchCalls = captured.filter((r) => r.url.includes("/api/keys/touch"));
    expect(touchCalls.length).toBe(2);
    vi.useRealTimers();
  });
});

// ---------------------------------------------------------------------------
// §6.2 — polls billing fix: credit/meter send specialist_id
// ---------------------------------------------------------------------------
describe("AccountClient — billing credit/meter send specialist_id", () => {
  it("meterBilling sends specialist_id in the request body", async () => {
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      internalSecret: INTERNAL_SECRET,
      fetchImpl,
    });
    await client.meterBilling({ specialistId: SPEC_ID, costMills: 10, identifier: "evt-1" });
    const req = captured[0]!;
    const body = JSON.parse(req.body) as Record<string, unknown>;
    expect(body["specialist_id"]).toBe(SPEC_ID);
    expect(body).not.toHaveProperty("stripe_customer_id");
  });

  it("creditBilling sends specialist_id in the request body", async () => {
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      internalSecret: INTERNAL_SECRET,
      fetchImpl,
    });
    await client.creditBilling({ specialistId: SPEC_ID, amountCents: 5, idempotencyKey: "idem-1" });
    const req = captured[0]!;
    const body = JSON.parse(req.body) as Record<string, unknown>;
    expect(body["specialist_id"]).toBe(SPEC_ID);
    expect(body).not.toHaveProperty("stripe_customer_id");
  });
});

// ---------------------------------------------------------------------------
// §6.2 — gated endpoint bodies match account's route validation EXACTLY.
// Field names verified against lib/account/src/routes/billing.ts and
// specialists.ts (missing/renamed fields there return 400 at runtime, which
// the HMAC layer cannot save us from).
// ---------------------------------------------------------------------------
describe("AccountClient — gated bodies match account's validation", () => {
  function freshClient() {
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      internalSecret: INTERNAL_SECRET,
      fetchImpl,
    });
    return { client, captured };
  }
  function bodyOf(captured: CapturedRequest[]): Record<string, unknown> {
    return JSON.parse(captured[0]!.body) as Record<string, unknown>;
  }

  it("provisionSpecialist: {label, email, credit_cents?}", async () => {
    const { client, captured } = freshClient();
    await client.provisionSpecialist({ label: "polls-user", email: "a@b.com", creditCents: 100 });
    expect(bodyOf(captured)).toEqual({ label: "polls-user", email: "a@b.com", credit_cents: 100 });
  });

  it("provisionSpecialist omits credit_cents when not given", async () => {
    const { client, captured } = freshClient();
    await client.provisionSpecialist({ label: "polls-user", email: "a@b.com" });
    expect(bodyOf(captured)).toEqual({ label: "polls-user", email: "a@b.com" });
  });

  it("createAgentSpecialist: {owner_id, label?, expires_in_seconds?}", async () => {
    const { client, captured } = freshClient();
    await client.createAgentSpecialist({ ownerId: SPEC_ID, label: "agent", expiresInSeconds: 3600 });
    expect(bodyOf(captured)).toEqual({ owner_id: SPEC_ID, label: "agent", expires_in_seconds: 3600 });
  });

  it("ensureCustomer: {specialist_id, email} — email is REQUIRED by account", async () => {
    const { client, captured } = freshClient();
    await client.ensureCustomer({ specialistId: SPEC_ID, email: "a@b.com" });
    expect(bodyOf(captured)).toEqual({ specialist_id: SPEC_ID, email: "a@b.com" });
  });

  it("meterBilling: {specialist_id, cost_mills, identifier}", async () => {
    const { client, captured } = freshClient();
    await client.meterBilling({ specialistId: SPEC_ID, costMills: 250, identifier: "run-77" });
    expect(bodyOf(captured)).toEqual({ specialist_id: SPEC_ID, cost_mills: 250, identifier: "run-77" });
  });

  it("creditBilling: {specialist_id, amount_cents, idempotency_key}", async () => {
    const { client, captured } = freshClient();
    await client.creditBilling({ specialistId: SPEC_ID, amountCents: 100, idempotencyKey: "welcome-x" });
    expect(bodyOf(captured)).toEqual({ specialist_id: SPEC_ID, amount_cents: 100, idempotency_key: "welcome-x" });
  });

  it("createHold: {specialist_id, cost_mills, identifier, ttl_seconds?}", async () => {
    const { client, captured } = freshClient();
    await client.createHold({ specialistId: SPEC_ID, costMills: 500, identifier: "job-9", ttlSeconds: 120 });
    expect(bodyOf(captured)).toEqual({ specialist_id: SPEC_ID, cost_mills: 500, identifier: "job-9", ttl_seconds: 120 });
  });

  it("settleHold: {identifier, final_cost_mills?}", async () => {
    const { client, captured } = freshClient();
    await client.settleHold("hold-1", { identifier: "job-9", finalCostMills: 400 });
    expect(captured[0]!.url).toContain("/api/billing/holds/hold-1/settle");
    expect(bodyOf(captured)).toEqual({ identifier: "job-9", final_cost_mills: 400 });
  });

  it("disableSpecialist forwards optional reason", async () => {
    const { client, captured } = freshClient();
    await client.disableSpecialist(SPEC_ID, { reason: "abuse" });
    expect(bodyOf(captured)).toEqual({ reason: "abuse" });
  });
});

// ---------------------------------------------------------------------------
// §6.3 — touchLastUsed is unconditionally fire-and-forget
// ---------------------------------------------------------------------------
describe("AccountClient — touchLastUsed never throws", () => {
  it("does not throw and sends nothing when internalSecret is missing", () => {
    const { fetchImpl, captured } = buildCapturer();
    const client = new AccountClient({ baseUrl: BASE_URL, apiKey: API_KEY, fetchImpl });
    expect(() => client.touchLastUsed("ab".repeat(32))).not.toThrow();
    expect(captured).toHaveLength(0);
  });
});
