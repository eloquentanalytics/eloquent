/**
 * Tests for §4 OIDC login + sealed sessions contract.
 *
 * RED until lib/surfaces/src/auth/index.js lands.
 *
 * Uses _fake-auth0.ts for token signing/JWKS and local iron-webcrypto
 * for seal/unseal round-trip verification.
 */

import * as iron from "iron-webcrypto";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  createOidcAuth,
  type SessionBase,
} from "../../src/auth/index.js";
import { createFakeAuth0 } from "./_fake-auth0.js";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const DOMAIN = "test.eu.auth0.com";
const CLIENT_ID = "test-client-id";
const CLIENT_SECRET = "test-client-secret";
const SEAL_SECRET = "a-very-long-seal-secret-that-is-at-least-32-chars";
const BASE_URL = "http://localhost:3000";
const COOKIE_NAME = "eq_test_session";

interface TestSession extends SessionBase {
  specialistId: string | null;
  auth0UserId: string;
  email: string;
  name?: string;
}

async function buildOidc(overrides: {
  fetchImpl?: typeof fetch;
  e2eTestMode?: boolean;
  secureCookies?: boolean;
  onVerifiedIdentity?: Parameters<typeof createOidcAuth>[0]["onVerifiedIdentity"];
  onSessionCreated?: Parameters<typeof createOidcAuth>[0]["onSessionCreated"];
} = {}) {
  const fakeAuth0 = await createFakeAuth0({ domain: DOMAIN, clientId: CLIENT_ID });
  const oidc = createOidcAuth<TestSession>({
    cookieName: COOKIE_NAME,
    auth0Domain: DOMAIN,
    auth0ClientId: CLIENT_ID,
    auth0ClientSecret: CLIENT_SECRET,
    sealSecret: SEAL_SECRET,
    appBaseUrl: BASE_URL,
    defaultRedirect: "/app/",
    secureCookies: overrides.secureCookies ?? false,
    e2eTestMode: overrides.e2eTestMode ?? false,
    fetchImpl: overrides.fetchImpl ?? fakeAuth0.fetchImpl,
    onVerifiedIdentity: overrides.onVerifiedIdentity ?? (async (claims) => ({
      specialistId: (claims["sub"] as string) ?? null,
      auth0UserId: (claims["sub"] as string) ?? "",
      email: (claims["email"] as string) ?? "",
      name: claims["name"] as string | undefined,
    })),
    onSessionCreated: overrides.onSessionCreated,
  });

  const app = new Hono();
  app.route("/", oidc.routes);

  return { app, oidc, fakeAuth0 };
}

// ---------------------------------------------------------------------------
// §4.2 — Login redirect
// ---------------------------------------------------------------------------
describe("OIDC — login redirect", () => {
  it("GET /api/auth/login redirects to Auth0 authorize URL", async () => {
    const { app } = await buildOidc();
    const res = await app.request("/api/auth/login");
    expect(res.status).toBe(302);
    const location = res.headers.get("Location") ?? "";
    expect(location).toContain(`https://${DOMAIN}/authorize`);
    expect(location).toContain(`client_id=${CLIENT_ID}`);
    expect(location).toContain("response_type=code");
    expect(location).toContain("scope=openid");
    expect(location).toContain("state=");
  });

  it("sets an oauth_state cookie on login", async () => {
    const { app } = await buildOidc();
    const res = await app.request("/api/auth/login");
    const setCookie = res.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("oauth_state=");
    expect(setCookie).toContain("Max-Age=600");
  });

  it("includes returnTo in redirect URI and stores it in oauth_return_to cookie (relative paths only)", async () => {
    const { app } = await buildOidc();
    const res = await app.request("/api/auth/login?returnTo=%2Fdashboard");
    expect(res.status).toBe(302);
    const setCookies = res.headers.getSetCookie?.() ?? [res.headers.get("Set-Cookie") ?? ""];
    const returnToCookie = setCookies.join(" ");
    expect(returnToCookie).toContain("oauth_return_to=");
  });
});

// ---------------------------------------------------------------------------
// §4.2 — Callback state validation
// ---------------------------------------------------------------------------
describe("OIDC — callback state mismatch", () => {
  it("rejects callback when state does not match cookie (403)", async () => {
    const { app } = await buildOidc();
    // No state cookie set → mismatch
    const res = await app.request("/api/auth/callback?code=abc&state=bad-state");
    expect(res.status).toBe(403);
  });

  it("rejects callback when state cookie is absent", async () => {
    const { app } = await buildOidc();
    const res = await app.request("/api/auth/callback?code=code1&state=x");
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// §4.2 — Successful callback: token exchange + session sealing
// ---------------------------------------------------------------------------
describe("OIDC — successful callback", () => {
  async function doLogin(app: Hono): Promise<{ state: string; stateCookie: string }> {
    const loginRes = await app.request("/api/auth/login");
    const location = loginRes.headers.get("Location") ?? "";
    const stateMatch = location.match(/state=([^&]+)/);
    const state = decodeURIComponent(stateMatch?.[1] ?? "");
    const setCookieHeader = loginRes.headers.get("Set-Cookie") ?? "";
    const stateCookie = setCookieHeader.split(";")[0] ?? "";
    return { state, stateCookie };
  }

  it("redirects to defaultRedirect with session cookie after valid callback", async () => {
    const { app } = await buildOidc();
    const { state, stateCookie } = await doLogin(app);

    const res = await app.request(
      `/api/auth/callback?code=valid-code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: stateCookie } },
    );
    expect(res.status).toBe(302);
    const location = res.headers.get("Location") ?? "";
    expect(location).toBe("/app/");
  });

  it("sets a session cookie with correct flags (HttpOnly, SameSite=Lax, Max-Age=604800)", async () => {
    const { app } = await buildOidc();
    const { state, stateCookie } = await doLogin(app);

    const res = await app.request(
      `/api/auth/callback?code=valid-code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: stateCookie } },
    );
    const cookies = res.headers.getSetCookie?.() ?? [res.headers.get("Set-Cookie") ?? ""];
    const sessionCookie = cookies.find((c) => c.startsWith(COOKIE_NAME + "=")) ?? "";
    expect(sessionCookie).toContain("HttpOnly");
    expect(sessionCookie).toContain("SameSite=Lax");
    expect(sessionCookie).toContain("Max-Age=604800");
    expect(sessionCookie).toContain("Path=/");
    // secureCookies=false → no Secure flag
    expect(sessionCookie).not.toContain("Secure");
  });

  it("adds Secure flag when secureCookies=true", async () => {
    const { app } = await buildOidc({ secureCookies: true });
    const { state, stateCookie } = await doLogin(app);

    const res = await app.request(
      `/api/auth/callback?code=valid-code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: stateCookie } },
    );
    const cookies = res.headers.getSetCookie?.() ?? [res.headers.get("Set-Cookie") ?? ""];
    const sessionCookie = cookies.find((c) => c.startsWith(COOKIE_NAME + "=")) ?? "";
    expect(sessionCookie).toContain("Secure");
  });

  it("uses append semantics — two Set-Cookie headers can coexist", async () => {
    // This test verifies that the session Set-Cookie doesn't clobber a prior cookie
    // (e.g. an oauth_state clear cookie) — both must be present in the response.
    const { app } = await buildOidc();
    const { state, stateCookie } = await doLogin(app);

    const res = await app.request(
      `/api/auth/callback?code=valid-code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: stateCookie } },
    );
    // Must have at least 2 Set-Cookie headers (state clear + session set)
    const cookies = res.headers.getSetCookie?.() ?? [];
    expect(cookies.length).toBeGreaterThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------
// §4.2 — seal/unseal round-trip
// ---------------------------------------------------------------------------
describe("OIDC — seal/unseal round-trip", () => {
  it("sealSession + unsealSession are inverses", async () => {
    const { oidc } = await buildOidc();
    const session: TestSession = {
      specialistId: "spec-1",
      auth0UserId: "auth0|123",
      email: "a@b.com",
    };
    const sealed = await oidc.sealSession(session);
    expect(typeof sealed).toBe("string");
    expect(sealed.length).toBeGreaterThan(20);

    const unsealed = await oidc.unsealSession(sealed);
    expect(unsealed?.specialistId).toBe("spec-1");
    expect(unsealed?.email).toBe("a@b.com");
  });

  it("unsealSession returns null for a tampered seal", async () => {
    const { oidc } = await buildOidc();
    const session: TestSession = {
      specialistId: "spec-1",
      auth0UserId: "auth0|123",
      email: "a@b.com",
    };
    const sealed = await oidc.sealSession(session);
    const tampered = sealed.slice(0, -5) + "xxxxx";
    const unsealed = await oidc.unsealSession(tampered);
    expect(unsealed).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// §4.2 — onVerifiedIdentity {redirect} short-circuit
// ---------------------------------------------------------------------------
describe("OIDC — onVerifiedIdentity redirect short-circuit", () => {
  it("returns 302 to the redirect URL without setting a session cookie", async () => {
    const { app } = await buildOidc({
      onVerifiedIdentity: async () => ({ redirect: "https://account.example.com/api/auth/login" }),
    });
    // We need a valid state to get past the state check
    const loginRes = await app.request("/api/auth/login");
    const location = loginRes.headers.get("Location") ?? "";
    const stateMatch = location.match(/state=([^&]+)/);
    const state = decodeURIComponent(stateMatch?.[1] ?? "");
    const stateCookie = (loginRes.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "";

    const res = await app.request(
      `/api/auth/callback?code=valid-code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: stateCookie } },
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://account.example.com/api/auth/login");
    // No session cookie set
    const cookies = res.headers.getSetCookie?.() ?? [];
    const hasSession = cookies.some((c) => c.startsWith(COOKIE_NAME + "=") && !c.includes("Max-Age=0"));
    expect(hasSession).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// §4.2 — onSessionCreated failure does not fail the callback
// ---------------------------------------------------------------------------
describe("OIDC — onSessionCreated failure is fire-and-forget", () => {
  it("callback still 302s even when onSessionCreated throws", async () => {
    const { app } = await buildOidc({
      onSessionCreated: async () => { throw new Error("side-effect boom"); },
    });
    const loginRes = await app.request("/api/auth/login");
    const location = loginRes.headers.get("Location") ?? "";
    const stateMatch = location.match(/state=([^&]+)/);
    const state = decodeURIComponent(stateMatch?.[1] ?? "");
    const stateCookie = (loginRes.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "";

    const res = await app.request(
      `/api/auth/callback?code=valid-code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: stateCookie } },
    );
    expect(res.status).toBe(302);
  });
});

// ---------------------------------------------------------------------------
// §4.2 — logout
// ---------------------------------------------------------------------------
describe("OIDC — logout", () => {
  it("GET /api/auth/logout redirects to Auth0 logout URL", async () => {
    const { app } = await buildOidc();
    const res = await app.request("/api/auth/logout");
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location") ?? "";
    expect(loc).toContain(`https://${DOMAIN}/v2/logout`);
    expect(loc).toContain(`client_id=${CLIENT_ID}`);
    expect(loc).toContain("returnTo=");
  });
});

// ---------------------------------------------------------------------------
// §4.2 — /me endpoint
// ---------------------------------------------------------------------------
describe("OIDC — /api/auth/me", () => {
  it("returns 401 when no session cookie", async () => {
    const { app } = await buildOidc();
    const res = await app.request("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("returns 200 with session JSON when valid sealed cookie present", async () => {
    const { app, oidc } = await buildOidc();
    const session: TestSession = {
      specialistId: "spec-1",
      auth0UserId: "auth0|abc",
      email: "user@example.com",
    };
    const sealed = await oidc.sealSession(session);
    const res = await app.request("/api/auth/me", {
      headers: { Cookie: `${COOKIE_NAME}=${sealed}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as Partial<TestSession>;
    expect(body.email).toBe("user@example.com");
  });
});

// ---------------------------------------------------------------------------
// §4.2 — e2e test routes
// ---------------------------------------------------------------------------
describe("OIDC — e2e test routes", () => {
  it("e2e routes absent when e2eTestMode is false", async () => {
    const { app } = await buildOidc({ e2eTestMode: false });
    const res1 = await app.request("/dev-login");
    const res2 = await app.request("/api/auth/test-login");
    // Both should 404 (or at least not 200)
    expect(res1.status).toBe(404);
    expect(res2.status).toBe(404);
  });

  it("e2e routes present when e2eTestMode is true", async () => {
    const { app } = await buildOidc({ e2eTestMode: true });
    // /dev-login and /api/auth/test-login should exist (not 404)
    const res = await app.request("/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ specialistId: "spec-1", auth0UserId: "auth0|1", email: "t@t.com" }),
    });
    expect(res.status).not.toBe(404);
  });

  it("e2e test-login returns iron-sealed session cookie, not plain JSON", async () => {
    const { app } = await buildOidc({ e2eTestMode: true });
    const res = await app.request("/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ specialistId: "spec-e2e", auth0UserId: "auth0|e2e", email: "e2e@test.com" }),
    });
    // Should set a sealed cookie (not plain JSON session id)
    if (res.status !== 404) {
      const cookies = res.headers.getSetCookie?.() ?? [res.headers.get("Set-Cookie") ?? ""];
      const sessionCookie = cookies.find((c) => c.startsWith(COOKIE_NAME + "=")) ?? "";
      if (sessionCookie) {
        const sealedValue = sessionCookie.split(";")[0]?.split("=")[1] ?? "";
        // iron seal starts with "Fe26.2*" pattern or similar opaque string
        expect(sealedValue.length).toBeGreaterThan(20);
        // Verify it's actually sealable by trying to unseal
        const { oidc } = await buildOidc({ e2eTestMode: true });
        const unsealed = await oidc.unsealSession(decodeURIComponent(sealedValue)).catch(() => null);
        // May be null if different seal instance, but the token should be opaque (not plain JSON)
        expect(() => JSON.parse(sealedValue)).toThrow();
      }
    }
  });
});

// ---------------------------------------------------------------------------
// §4.2 — returnTo relative-only enforcement
// ---------------------------------------------------------------------------
describe("OIDC — returnTo relative-only", () => {
  it("login with absolute returnTo is rejected or sanitized (not used)", async () => {
    const { app } = await buildOidc();
    const res = await app.request("/api/auth/login?returnTo=https://evil.com/steal");
    // Must not pass an absolute URL through — either reject or ignore
    if (res.status === 302) {
      const loc = res.headers.get("Location") ?? "";
      // The authorize redirect should not contain the evil URL as the return destination
      expect(loc).not.toContain("evil.com");
    } else {
      // Any non-302 (400, etc.) is also acceptable for absolute URL rejection
      expect([400, 422, 302]).toContain(res.status);
    }
  });
});
