/**
 * Tests for account service security hardening (SPEC §16).
 *
 * Items covered:
 *   §16.1 Rate limiting — 429 after exceeding per-IP limits on targeted routes.
 *   §16.2 Service-key + wallet gating — POST /api/keys and POST /api/specialists/wallet
 *          now require the internal gate (reject 503 when not configured).
 *   §16.3 IDOR fix — POST /api/specialists now requires the internal gate.
 *   §16.4 Security headers — every response carries CSP, HSTS, X-Content-Type-Options, etc.
 *   §16.5 AUTH0_SECRET entropy floor — startup throws when the secret is < 32 chars.
 *   §16.6 __Host- cookie prefix — production uses __Host-eq_account_session.
 *   §16.7 XSS sweep is in the web JS source; tested via human/agent-console tests.
 *         (DOM behaviour cannot run in node env; the source audit is sufficient here.)
 *   §16.8 XFF trust model documented in source — tested via the existing internal-gate
 *          trustProxy suite (test/unit/internal-gate.test.ts). No duplicate needed.
 *
 * All tests use the in-process Hono app via `buildApp()` from `_setup.ts` so
 * no real Postgres / Stripe / Auth0 is needed. Mocks are declared per describe
 * block using vi.mock.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  buildApp,
  fetchApp,
  TEST_SECRET,
  TEST_APP_BASE,
  bake,
  TEST_SESSION,
} from "./_setup.js";
import type { AppDeps } from "../src/app.js";
import { createHash, createHmac } from "node:crypto";

// ---------------------------------------------------------------------------
// Shared stubs — the real lib functions are replaced before createAccountApp
// is called, so these paths must be mocked before the `buildApp()` call they
// feed into. We can't use top-level vi.mock here because the tests import
// createAccountApp indirectly; the module registry handles the replacement
// when vi.mock appears at module scope.
// ---------------------------------------------------------------------------

// Stub lookupApiKey so bearer auth passes without a real DB.
vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (token === "eqk-valid-abc") {
      return { specialistId: "spec-id-1", email: "u@e.co", isOwner: true, keyId: "kid-1", keyPrefix: "eqk-vali" };
    }
    return null;
  }),
  createApiKey: vi.fn(async () => ({
    id: "key-id-new",
    plaintextKey: "eqk-newkey",
    keyPrefix: "eqk-newk",
    label: "",
    expiresAt: null,
    createdAt: new Date().toISOString(),
  })),
  createServiceKey: vi.fn(async () => ({
    id: "svc-key-id",
    plaintextKey: "eqk-svckey",
    keyPrefix: "eqk-svck",
    label: "",
    expiresAt: null,
    createdAt: new Date().toISOString(),
  })),
  revokeApiKey: vi.fn(async () => true),
  revokeServiceKey: vi.fn(async () => true),
  listApiKeys: vi.fn(async () => []),
  listServiceKeys: vi.fn(async () => []),
  touchLastUsed: vi.fn(async () => {}),
  validateApiKey: vi.fn(async () => null),
}));

// Stub upsertSpecialist so POST /api/specialists doesn't need a DB.
vi.mock("../src/lib/specialists.js", () => ({
  upsertSpecialist: vi.fn(async () => ({
    specialist: { id: "spec-id-1", ownerId: null, auth0UserId: "auth0|u", email: "u@e.co", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    isNew: false,
  })),
  getSpecialistById: vi.fn(async (_db: unknown, id: string) => {
    if (id === "spec-id-1") {
      return { id: "spec-id-1", ownerId: null, auth0UserId: "auth0|u", email: "u@e.co", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    }
    return null;
  }),
  createWalletSpecialist: vi.fn(async () => ({
    specialist: { id: "wallet-spec-id", ownerId: null, walletAddress: "0xabc", email: "0xabc@wallet.eloquentpoll.com", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    apiKey: "eqk-walletkey",
  })),
  provisionSpecialist: vi.fn(async () => ({
    specialist: { id: "prov-spec-id", ownerId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    apiKey: "eqk-provkey",
    isNew: true,
  })),
  createAgentSpecialist: vi.fn(async () => {
    throw new Error("OWNER_NOT_FOUND");
  }),
  disableSpecialist: vi.fn(async () => null),
  enableSpecialist: vi.fn(async () => null),
  setSpendCaps: vi.fn(async () => ({ dailyCapCents: null, monthlyCapCents: null, lifetimeCapCents: null })),
}));

// ---------------------------------------------------------------------------
// Helper: build a valid internal-gate signed request for tests that need to
// pass the gate. Mirrors the signing in test/unit/internal-gate.test.ts.
// ---------------------------------------------------------------------------

const INTERNAL_SECRET = "test-internal-gate-secret-32bytes!";
const INTERNAL_ALLOWLIST = "127.0.0.1/32";

function sign(canonical: string): string {
  return createHmac("sha256", INTERNAL_SECRET).update(canonical).digest("hex");
}

function internalAuthHeader(method: string, path: string, body: string, tMs: number): string {
  const bodyHash = createHash("sha256").update(body).digest("hex");
  const canonical = `${method.toUpperCase()}\n${path}\n${bodyHash}\n${tMs}`;
  return `t=${tMs},sig=${sign(canonical)}`;
}

/** Build app with internal gate configured so internal-gated routes can pass. */
function buildGatedApp(overrides: Partial<AppDeps> = {}) {
  return buildApp({
    internalIpAllowlist: INTERNAL_ALLOWLIST,
    internalSecret: INTERNAL_SECRET,
    internalTrustProxy: true, // so we can spoof IP via XFF in tests
    ...overrides,
  });
}

// Synthetic env that supplies a loopback socket IP (used by non-trustProxy tests).
function envWithIp(ip: string): unknown {
  return { incoming: { socket: { remoteAddress: ip } } };
}

// ---------------------------------------------------------------------------
// §16.4 Security response headers
// ---------------------------------------------------------------------------

describe("§16.4 Security response headers", () => {
  it("GET /health carries X-Content-Type-Options: nosniff", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/health");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("GET /health carries X-Frame-Options: DENY", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/health");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
  });

  it("GET /health carries a Referrer-Policy header", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/health");
    expect(res.headers.get("Referrer-Policy")).toBeTruthy();
  });

  it("GET /health carries Strict-Transport-Security in production", async () => {
    // HSTS is production-only (not meaningful on local http).
    const app = buildApp({ secureCookies: true });
    const res = await fetchApp(app, "/health");
    // In production (secureCookies=true) the HSTS header is present.
    expect(res.headers.get("Strict-Transport-Security")).toBeTruthy();
  });

  it("GET /health carries Content-Security-Policy", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/health");
    const csp = res.headers.get("Content-Security-Policy");
    expect(csp).toBeTruthy();
    // Must include script-src 'self' (no unsafe-inline for scripts).
    expect(csp).toContain("script-src 'self'");
  });

  it("JSON API route carries the same security headers", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/auth/me");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
  });
});

// ---------------------------------------------------------------------------
// §16.5 AUTH0_SECRET entropy floor
// ---------------------------------------------------------------------------

describe("§16.5 AUTH0_SECRET entropy floor", () => {
  it("createAccountApp throws synchronously if auth0Secret is shorter than 32 chars", async () => {
    // Import createAccountApp directly for the startup-check test.
    const { createAccountApp } = await import("../src/app.js");

    const shortSecret = "short";
    expect(() =>
      createAccountApp({
        db: {} as never,
        stripe: {} as never,
        stripeWebhookSecret: "whsec_test",
        serviceFeeRate: 0,
        internalIpAllowlist: "",
        internalSecret: "",
        internalClockSkewSeconds: 60,
        internalTrustProxy: false,
        x402FacilitatorUrl: "",
        x402ReceiveAddress: "",
        x402Network: "base",
        x402Asset: "USDC",
        auth0Domain: "test.auth0.com",
        auth0ClientId: "cid",
        auth0ClientSecret: "csecret",
        auth0Secret: shortSecret,
        appBaseUrl: TEST_APP_BASE,
      }),
    ).toThrow(/AUTH0_SECRET must be at least 32 characters/i);
  });

  it("createAccountApp does NOT throw when auth0Secret is exactly 32 chars", async () => {
    const { createAccountApp } = await import("../src/app.js");
    // 32 characters exactly — must not throw.
    expect(() =>
      createAccountApp({
        db: {} as never,
        stripe: {} as never,
        stripeWebhookSecret: "whsec_test",
        serviceFeeRate: 0,
        internalIpAllowlist: "",
        internalSecret: "",
        internalClockSkewSeconds: 60,
        internalTrustProxy: false,
        x402FacilitatorUrl: "",
        x402ReceiveAddress: "",
        x402Network: "base",
        x402Asset: "USDC",
        auth0Domain: "test.auth0.com",
        auth0ClientId: "cid",
        auth0ClientSecret: "csecret",
        auth0Secret: "12345678901234567890123456789012", // exactly 32
        appBaseUrl: TEST_APP_BASE,
      }),
    ).not.toThrow();
  });

  it("createAccountApp does NOT throw when auth0Secret is > 32 chars (the standard test secret)", () => {
    // The test suite uses TEST_SECRET which is 40 bytes — must not throw.
    const app = buildApp(); // uses TEST_SECRET (40 chars)
    expect(app).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// §16.6 __Host- cookie prefix in production
// ---------------------------------------------------------------------------

describe("§16.6 __Host- session cookie prefix", () => {
  it("uses plain eq_account_session in non-production (secureCookies=false)", async () => {
    // The session.ts exports SESSION_COOKIE_NAME which should reflect the env.
    // We can test via the /dev-login endpoint which sets a cookie (requires e2eTestMode).
    const app = buildApp({ secureCookies: false, e2eTestMode: true });
    const res = await fetchApp(app, "/dev-login?email=x@test.com&auth0_user_id=auth0|x");
    const cookies = res.headers.get("Set-Cookie") ?? "";
    // In dev mode the cookie name must NOT start with __Host-.
    expect(cookies).toContain("eq_account_session=");
    expect(cookies).not.toContain("__Host-eq_account_session=");
  });

  it("uses __Host- prefix when secureCookies=true (production mode)", async () => {
    const app = buildApp({ secureCookies: true, e2eTestMode: true });
    const res = await fetchApp(app, "/dev-login?email=x@test.com&auth0_user_id=auth0|x");
    const cookies = res.headers.get("Set-Cookie") ?? "";
    // In production the cookie must use the __Host- prefix.
    expect(cookies).toContain("__Host-eq_account_session=");
  });

  it("auth middleware reads __Host- cookie in production and accepts a valid session", async () => {
    // Seal a session using the production cookie name and verify that
    // the auth middleware on /api/auth/me decodes it correctly.
    const sealed = await bake(TEST_SESSION, TEST_SECRET);
    const app = buildApp({ secureCookies: true });
    const res = await fetchApp(app, "/api/auth/me", {
      headers: { Cookie: `__Host-eq_account_session=${sealed}` },
    });
    expect(res.status).toBe(200);
    const json = await res.json() as { specialistId: string };
    expect(json.specialistId).toBe(TEST_SESSION.specialistId);
  });

  it("auth middleware in production rejects the plain (non-prefixed) cookie name", async () => {
    // When production mode is on, a cookie without the __Host- prefix must not authenticate.
    const sealed = await bake(TEST_SESSION, TEST_SECRET);
    const app = buildApp({ secureCookies: true });
    const res = await fetchApp(app, "/api/auth/me", {
      headers: { Cookie: `eq_account_session=${sealed}` },
    });
    // Should fail auth (401) since the right cookie name is not present.
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// §16.2 / §16.3 Service-key + wallet + specialist gating (internal gate)
// ---------------------------------------------------------------------------

describe("§16.2 POST /api/keys requires internal gate", () => {
  it("returns 503 when internal gate is not configured (no IP allowlist or secret)", async () => {
    // buildApp() uses empty internalIpAllowlist + internalSecret by default.
    const app = buildApp();
    const res = await fetchApp(app, "/api/keys", {
      method: "POST",
      headers: {
        "Authorization": "Bearer eqk-valid-abc",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ label: "test" }),
    });
    expect(res.status).toBe(503);
    const json = await res.json() as { error: string };
    expect(json.error).toContain("Internal gate not configured");
  });

  it("returns 403 when IP is not in the allowlist", async () => {
    const app = buildGatedApp();
    const body = JSON.stringify({ label: "test" });
    const now = Date.now();
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/keys`, {
        method: "POST",
        headers: {
          "Authorization": "Bearer eqk-valid-abc",
          "Content-Type": "application/json",
          "X-Forwarded-For": "9.9.9.9",
          "X-Account-Internal-Auth": internalAuthHeader("POST", "/api/keys", body, now),
        },
        body,
      }),
    );
    expect(res.status).toBe(403);
  });

  it("passes through when the internal gate is satisfied", async () => {
    const app = buildGatedApp();
    const body = JSON.stringify({ label: "test" });
    const now = Date.now();
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/keys`, {
        method: "POST",
        headers: {
          "Authorization": "Bearer eqk-valid-abc",
          "Content-Type": "application/json",
          "X-Forwarded-For": "127.0.0.1",
          "X-Account-Internal-Auth": internalAuthHeader("POST", "/api/keys", body, now),
        },
        body,
      }),
    );
    // Should get a 201 from the key creation handler (not a gate error).
    expect(res.status).toBe(201);
  });
});

describe("§16.2 POST /api/specialists/wallet requires internal gate", () => {
  it("returns 503 when internal gate is not configured", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/wallet", {
      method: "POST",
      headers: {
        "Authorization": "Bearer eqk-valid-abc",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ address: "0xdeadbeef" }),
    });
    expect(res.status).toBe(503);
  });

  it("passes through when the internal gate is satisfied", async () => {
    const app = buildGatedApp();
    const body = JSON.stringify({ address: "0xdeadbeef" });
    const now = Date.now();
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/specialists/wallet`, {
        method: "POST",
        headers: {
          "Authorization": "Bearer eqk-valid-abc",
          "Content-Type": "application/json",
          "X-Forwarded-For": "127.0.0.1",
          "X-Account-Internal-Auth": internalAuthHeader("POST", "/api/specialists/wallet", body, now),
        },
        body,
      }),
    );
    expect(res.status).toBe(201);
  });
});

describe("§16.3 POST /api/specialists (IDOR fix) requires internal gate", () => {
  it("returns 503 when internal gate is not configured", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists", {
      method: "POST",
      headers: {
        "Authorization": "Bearer eqk-valid-abc",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ auth0_user_id: "auth0|victim", email: "victim@evil.com" }),
    });
    expect(res.status).toBe(503);
  });

  it("passes through when the internal gate is satisfied", async () => {
    const app = buildGatedApp();
    const body = JSON.stringify({ auth0_user_id: "auth0|u", email: "u@e.co" });
    const now = Date.now();
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/specialists`, {
        method: "POST",
        headers: {
          "Authorization": "Bearer eqk-valid-abc",
          "Content-Type": "application/json",
          "X-Forwarded-For": "127.0.0.1",
          "X-Account-Internal-Auth": internalAuthHeader("POST", "/api/specialists", body, now),
        },
        body,
      }),
    );
    expect(res.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// §16.1 Rate limiting
// ---------------------------------------------------------------------------

describe("§16.1 Rate limiting", () => {
  it("GET /api/auth/login returns 429 after 20 requests from the same IP", async () => {
    const app = buildApp();
    // Fire 20 requests (all should be <= limit) — Auth0 redirects to 302, we don't care.
    for (let i = 0; i < 20; i++) {
      await app.fetch(
        new Request(`${TEST_APP_BASE}/api/auth/login`),
        envWithIp("10.0.0.100"),
      );
    }
    // The 21st must be 429.
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/auth/login`),
      envWithIp("10.0.0.100"),
    );
    expect(res.status).toBe(429);
    const json = await res.json() as { error: string };
    expect(json.error).toMatch(/too many requests/i);
  });

  it("different IPs have independent rate-limit counters", async () => {
    const app = buildApp();
    // Exhaust the limit for IP A.
    for (let i = 0; i < 21; i++) {
      await app.fetch(
        new Request(`${TEST_APP_BASE}/api/auth/login`),
        envWithIp("10.0.0.200"),
      );
    }
    // IP B must still get a normal response (302 redirect to Auth0, not 429).
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/auth/login`),
      envWithIp("10.0.0.201"),
    );
    expect(res.status).not.toBe(429);
  });

  it("POST /api/specialists/:id/keys returns 429 after 20 requests from same IP", async () => {
    const app = buildGatedApp();
    const specialistId = "spec-id-1";
    const body = JSON.stringify({});
    // Each request must also have valid auth (bearer) and valid internal gate.
    // We pass the gate but hammer the rate limiter.
    for (let i = 0; i < 20; i++) {
      const now = Date.now();
      const path = `/api/specialists/${specialistId}/keys`;
      await app.fetch(
        new Request(`${TEST_APP_BASE}${path}`, {
          method: "POST",
          headers: {
            "Authorization": "Bearer eqk-valid-abc",
            "Content-Type": "application/json",
            "X-Forwarded-For": "10.1.0.1",
            "X-Account-Internal-Auth": internalAuthHeader("POST", path, body, now),
          },
          body,
        }),
      );
    }
    // 21st should be 429.
    const now = Date.now();
    const path = `/api/specialists/${specialistId}/keys`;
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}${path}`, {
        method: "POST",
        headers: {
          "Authorization": "Bearer eqk-valid-abc",
          "Content-Type": "application/json",
          "X-Forwarded-For": "10.1.0.1",
          "X-Account-Internal-Auth": internalAuthHeader("POST", path, body, now),
        },
        body,
      }),
    );
    expect(res.status).toBe(429);
  });
});
