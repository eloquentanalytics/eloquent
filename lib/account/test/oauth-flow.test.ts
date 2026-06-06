/**
 * Task 17 — oauth-flow.test.ts
 *
 * Drives the Auth0 round trip without touching Auth0:
 *   - jose.jwtVerify is mocked to resolve with a deterministic payload by
 *     default; individual tests override it for the bad-token path.
 *   - global.fetch is mocked so the callback's POST to
 *     `https://${AUTH0_DOMAIN}/oauth/token` resolves to a fake response.
 *   - upsertSpecialist is mocked so we can assert it was called and so the
 *     callback has a deterministic specialist id to seal into the session.
 *
 * The test specifically verifies:
 *   * /api/auth/login         — Auth0 redirect, state cookie, returnTo cookie
 *   * /api/auth/login open-redirect rejection
 *   * /api/auth/callback      — happy path lands a sealed session cookie and
 *     redirects to the stashed returnTo
 *   * /api/auth/callback      — state mismatch -> 403
 *   * /api/auth/callback      — bad ID token   -> 401 and NO session
 *   * /api/auth/me            — round trip with the session cookie returned
 *     by the callback
 *   * /api/auth/logout        — Auth0 logout redirect + cookie cleared
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token === "string" && token.startsWith("eqk-valid-")) {
      return { specialistId: "spec-id-1", email: "u@e.co" };
    }
    return null;
  }),
}));

vi.mock("../src/lib/specialists.js", () => ({
  upsertSpecialist: vi.fn(async () => ({
    specialist: {
      id: "spec-id-1",
      ownerId: null,
      auth0UserId: "auth0|u",
      email: "u@e.co",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      walletAddress: null,
      disabledAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    isNew: false,
  })),
}));

// Keep the rest of jose intact (createRemoteJWKSet must still construct) and
// override jwtVerify only.
vi.mock("jose", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jose")>();
  return {
    ...actual,
    jwtVerify: vi.fn(async () => ({
      payload: {
        sub: "auth0|u",
        email: "u@e.co",
        name: "U",
        picture: "",
      },
      protectedHeader: {},
      key: {},
    })),
  };
});

import { jwtVerify } from "jose";
import { upsertSpecialist } from "../src/lib/specialists.js";
import {
  buildApp,
  fetchApp,
  bake,
  TEST_SESSION,
  cookieHeader,
} from "./_setup.js";

const jwtVerifyMock = vi.mocked(jwtVerify);
const upsertMock = vi.mocked(upsertSpecialist);

/**
 * Install a global fetch stub that mimics the Auth0 token-exchange JSON.
 * Individual tests can override it for the failure paths.
 */
function mockTokenExchange(): void {
  global.fetch = vi.fn(async () =>
    new Response(
      JSON.stringify({ id_token: "fake.jwt.token", access_token: "x" }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  ) as unknown as typeof fetch;
}

/**
 * Parse Set-Cookie header(s) from a Response and return the `name` cookie's
 * value (decoded as the cookie syntax says — no URL decoding here, raw value).
 * Returns undefined if the cookie isn't present.
 */
function readSetCookie(res: Response, name: string): string | undefined {
  // Hono on Node uses standard Headers; getSetCookie() is the canonical way.
  const cookies = res.headers.getSetCookie?.() ?? [];
  for (const line of cookies) {
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    if (line.slice(0, eq) !== name) continue;
    const rest = line.slice(eq + 1);
    const semi = rest.indexOf(";");
    return semi === -1 ? rest : rest.slice(0, semi);
  }
  return undefined;
}

describe("OAuth flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset jwtVerify to the default happy-path resolution.
    jwtVerifyMock.mockResolvedValue({
      payload: {
        sub: "auth0|u",
        email: "u@e.co",
        name: "U",
        picture: "",
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      protectedHeader: {} as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      key: {} as any,
    });
    mockTokenExchange();
  });

  it("GET /api/auth/login redirects to Auth0 and sets oauth_state cookie", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/auth/login");
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location") ?? "";
    expect(loc.startsWith("https://test.auth0.com/authorize?")).toBe(true);
    expect(loc).toContain("state=");
    expect(loc).toContain("client_id=test-client-id");
    expect(loc).toContain(
      `redirect_uri=${encodeURIComponent("http://localhost:3000/api/auth/callback")}`,
    );
    const state = readSetCookie(res, "oauth_state");
    expect(state).toBeTruthy();
  });

  it("GET /api/auth/login?returnTo=/app/keys stashes oauth_return_to cookie", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/auth/login?returnTo=/app/keys");
    expect(res.status).toBe(302);
    const stashed = readSetCookie(res, "oauth_return_to");
    expect(stashed).toBe(encodeURIComponent("/app/keys"));
  });

  it("GET /api/auth/login rejects open-redirect targets (//evil.com, https://evil.com)", async () => {
    const app = buildApp();

    const r1 = await fetchApp(app, "/api/auth/login?returnTo=//evil.com");
    expect(r1.status).toBe(302);
    expect(readSetCookie(r1, "oauth_return_to")).toBeUndefined();

    const r2 = await fetchApp(
      app,
      "/api/auth/login?returnTo=https://evil.com",
    );
    expect(r2.status).toBe(302);
    expect(readSetCookie(r2, "oauth_return_to")).toBeUndefined();
  });

  it("callback happy path: 302 to returnTo, sets sealed session, calls upsertSpecialist", async () => {
    const app = buildApp();
    const state = "S";
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: {
        Cookie: cookieHeader({
          oauth_state: state,
          oauth_return_to: encodeURIComponent("/app/"),
        }),
      },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/app/");
    const sessionCookie = readSetCookie(res, "eq_account_session");
    expect(sessionCookie).toBeTruthy();
    expect((sessionCookie ?? "").length).toBeGreaterThan(10);

    expect(upsertMock).toHaveBeenCalledTimes(1);
    const callArgs = upsertMock.mock.calls[0]?.[1];
    expect(callArgs).toEqual({ auth0UserId: "auth0|u", email: "u@e.co" });
  });

  it("callback rejects state mismatch with 403", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: { Cookie: cookieHeader({ oauth_state: "DIFFERENT" }) },
    });
    expect(res.status).toBe(403);
    expect(readSetCookie(res, "eq_account_session")).toBeUndefined();
  });

  it("callback returns 401 and sets no session when jwtVerify rejects", async () => {
    jwtVerifyMock.mockRejectedValueOnce(new Error("bad signature"));
    const app = buildApp();
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: { Cookie: cookieHeader({ oauth_state: "S" }) },
    });
    expect(res.status).toBe(401);
    expect(readSetCookie(res, "eq_account_session")).toBeUndefined();
  });

  it("once sealed, the session cookie unlocks GET /app/", async () => {
    const app = buildApp();
    const sealed = await bake(TEST_SESSION);
    const res = await fetchApp(app, "/app/", {
      headers: { Cookie: cookieHeader({ eq_account_session: sealed }) },
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Account overview");
  });

  it("GET /api/auth/me returns identity JSON with a valid session", async () => {
    const app = buildApp();
    const sealed = await bake(TEST_SESSION);
    const res = await fetchApp(app, "/api/auth/me", {
      headers: { Cookie: cookieHeader({ eq_account_session: sealed }) },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      specialistId: string;
      email: string;
      name?: string;
    };
    expect(body.specialistId).toBe(TEST_SESSION.specialistId);
    expect(body.email).toBe(TEST_SESSION.email);
  });

  it("GET /api/auth/me with no cookie returns 401", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("GET /api/auth/logout redirects to Auth0 /v2/logout and clears the session cookie", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/auth/logout");
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location") ?? "";
    expect(loc.startsWith("https://test.auth0.com/v2/logout?")).toBe(true);
    expect(loc).toContain("client_id=test-client-id");

    // The cookie clear is communicated via Max-Age=0 on a Set-Cookie line
    // for the session cookie name.
    const cookies = res.headers.getSetCookie?.() ?? [];
    const clearLine = cookies.find((c) => c.startsWith("eq_account_session="));
    expect(clearLine).toBeTruthy();
    expect(clearLine).toContain("Max-Age=0");
  });
});
