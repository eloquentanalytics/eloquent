/**
 * Tail Auth0 routes (SPEC §5) — end-to-end coverage of the self-hosted OIDC
 * surface and the owner auto-whitelist hook.
 *
 * jose.jwtVerify, global.fetch, and postgres are all mocked. The tagged-
 * template DB stub records every SQL call so we can assert that the callback
 * upserts `tail.whitelist` for the owner email and does NOT touch it for any
 * other email.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Hono } from "hono";

// Keep the rest of jose intact (createRemoteJWKSet must still construct) and
// override jwtVerify only.
vi.mock("jose", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jose")>();
  return {
    ...actual,
    jwtVerify: vi.fn(async () => ({
      payload: {
        sub: "auth0|owner",
        email: "philip@eloquentanalytics.com",
        name: "Phil",
      },
      protectedHeader: {},
      key: {},
    })),
  };
});

import { jwtVerify } from "jose";
import { createAuthRoutes } from "../src/routes/auth.js";
import { sealSession, type SessionData } from "../src/lib/session.js";

const jwtVerifyMock = vi.mocked(jwtVerify);

const TEST_SECRET = "test-secret-32-bytes-min-length-padding!";
const TEST_APP_BASE = "http://localhost:3000";
const OWNER_EMAIL = "philip@eloquentanalytics.com";

/**
 * Recording tagged-template DB stub. Captures the SQL strings (joined by
 * `?` placeholders for each interpolation) plus the parameter values so
 * tests can assert which queries fired and with what bound values.
 *
 * Returns `[]` by default for every SELECT and exposes a `.catch` method
 * so the auth route's `await ... .catch(...)` chain compiles.
 */
interface DbCall {
  sql: string;
  values: unknown[];
}

interface FakeDb {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (strings: TemplateStringsArray, ...values: unknown[]): any;
  calls: DbCall[];
  reset: () => void;
}

function makeFakeDb(): FakeDb {
  const calls: DbCall[] = [];
  const fn = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ sql: strings.join("?"), values });
    // postgres.js returns a thenable that also has .catch — fake a fulfilled
    // empty result that supports both await and .catch().
    const result = Promise.resolve([]);
    return result;
  }) as FakeDb;
  fn.calls = calls;
  fn.reset = () => {
    calls.length = 0;
  };
  return fn;
}

/** Build an app whose only mount is the auth routes under test. */
function buildAuthApp(overrides: {
  db?: FakeDb;
  ownerEmail?: string;
} = {}): { app: Hono; db: FakeDb } {
  const db = overrides.db ?? makeFakeDb();
  const app = createAuthRoutes({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: db as unknown as any,
    auth0Domain: "test.auth0.com",
    auth0ClientId: "test-client-id",
    auth0ClientSecret: "test-client-secret",
    auth0Secret: TEST_SECRET,
    appBaseUrl: TEST_APP_BASE,
    secureCookies: false,
    ...(overrides.ownerEmail !== undefined
      ? { ownerEmail: overrides.ownerEmail }
      : { ownerEmail: OWNER_EMAIL }),
  });
  return { app, db };
}

async function fetchApp(
  app: Hono,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const url = path.startsWith("http") ? path : `${TEST_APP_BASE}${path}`;
  return app.fetch(new Request(url, init));
}

/** Stub global.fetch to mimic Auth0's token exchange. */
function mockTokenExchange(): void {
  global.fetch = vi.fn(async () =>
    new Response(
      JSON.stringify({ id_token: "fake.jwt.token", access_token: "x" }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  ) as unknown as typeof fetch;
}

/**
 * Read one Set-Cookie value by name from a Response (raw value, no URL
 * decoding). Returns undefined if absent.
 */
function readSetCookie(res: Response, name: string): string | undefined {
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

function cookieHeader(pairs: Record<string, string | undefined>): string {
  return Object.entries(pairs)
    .filter(([, v]) => typeof v === "string")
    .map(([k, v]) => `${k}=${v as string}`)
    .join("; ");
}

describe("Tail Auth0 routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    jwtVerifyMock.mockResolvedValue({
      payload: {
        sub: "auth0|owner",
        email: OWNER_EMAIL,
        name: "Phil",
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      protectedHeader: {} as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      key: {} as any,
    });
    mockTokenExchange();
  });

  it("GET /api/auth/login redirects to Auth0 with the right client_id and redirect_uri", async () => {
    const { app } = buildAuthApp();
    const res = await fetchApp(app, "/api/auth/login");
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location") ?? "";
    expect(loc.startsWith("https://test.auth0.com/authorize?")).toBe(true);
    expect(loc).toContain("client_id=test-client-id");
    expect(loc).toContain(
      `redirect_uri=${encodeURIComponent(`${TEST_APP_BASE}/api/auth/callback`)}`,
    );
    expect(loc).toContain("state=");
    expect(readSetCookie(res, "oauth_state")).toBeTruthy();
  });

  it("callback with owner email upserts whitelist row + sets sealed session cookie", async () => {
    const { app, db } = buildAuthApp();
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: {
        Cookie: cookieHeader({ oauth_state: "S" }),
        "x-forwarded-for": "203.0.113.42",
      },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/app/");

    // Sealed session cookie present.
    const sessionCookie = readSetCookie(res, "eq_tail_session");
    expect(sessionCookie).toBeTruthy();
    expect((sessionCookie ?? "").length).toBeGreaterThan(10);

    // Two SQL calls fire on the owner branch: the stale-cleanup DELETE and
    // the upsert INSERT ... ON CONFLICT.
    const upsertCall = db.calls.find((c) =>
      c.sql.includes("INSERT INTO tail.whitelist"),
    );
    expect(upsertCall).toBeTruthy();
    expect(upsertCall?.values).toContain("203.0.113.42");
    // Label is `owner-auto:<ip>` and is bound TWICE — once on INSERT, once on
    // the ON CONFLICT DO UPDATE branch.
    const labelOccurrences = (upsertCall?.values ?? []).filter(
      (v) => v === "owner-auto:203.0.113.42",
    );
    expect(labelOccurrences.length).toBeGreaterThanOrEqual(1);
  });

  it("callback with non-owner email seals a session but does NOT touch the whitelist", async () => {
    jwtVerifyMock.mockResolvedValueOnce({
      payload: {
        sub: "auth0|stranger",
        email: "stranger@example.com",
        name: "Stranger",
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      protectedHeader: {} as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      key: {} as any,
    });

    const { app, db } = buildAuthApp();
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: {
        Cookie: cookieHeader({ oauth_state: "S" }),
        "x-forwarded-for": "198.51.100.7",
      },
    });
    expect(res.status).toBe(302);
    expect(readSetCookie(res, "eq_tail_session")).toBeTruthy();

    // Zero DB calls — non-owner branch must not write to the whitelist.
    expect(db.calls).toEqual([]);
  });

  it("callback rejects state mismatch with 403", async () => {
    const { app, db } = buildAuthApp();
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: { Cookie: cookieHeader({ oauth_state: "DIFFERENT" }) },
    });
    expect(res.status).toBe(403);
    expect(readSetCookie(res, "eq_tail_session")).toBeUndefined();
    expect(db.calls).toEqual([]);
  });

  it("callback returns 401 and sets no session when jwtVerify rejects", async () => {
    jwtVerifyMock.mockRejectedValueOnce(new Error("bad signature"));
    const { app, db } = buildAuthApp();
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: { Cookie: cookieHeader({ oauth_state: "S" }) },
    });
    expect(res.status).toBe(401);
    expect(readSetCookie(res, "eq_tail_session")).toBeUndefined();
    expect(db.calls).toEqual([]);
  });

  it("GET /api/auth/me returns session JSON when cookie present", async () => {
    const { app } = buildAuthApp();
    const session: SessionData = {
      auth0UserId: "auth0|owner",
      email: OWNER_EMAIL,
      name: "Phil",
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
    const sealed = await sealSession(session, TEST_SECRET);
    const res = await fetchApp(app, "/api/auth/me", {
      headers: { Cookie: cookieHeader({ eq_tail_session: sealed }) },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      auth0UserId: string;
      email: string;
      name?: string;
    };
    expect(body.auth0UserId).toBe("auth0|owner");
    expect(body.email).toBe(OWNER_EMAIL);
    expect(body.name).toBe("Phil");
  });

  it("GET /api/auth/me with no cookie returns 401", async () => {
    const { app } = buildAuthApp();
    const res = await fetchApp(app, "/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("GET /api/auth/logout redirects to Auth0 /v2/logout and clears the session cookie", async () => {
    const { app } = buildAuthApp();
    const res = await fetchApp(app, "/api/auth/logout");
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location") ?? "";
    expect(loc.startsWith("https://test.auth0.com/v2/logout?")).toBe(true);
    expect(loc).toContain("client_id=test-client-id");

    const cookies = res.headers.getSetCookie?.() ?? [];
    const clearLine = cookies.find((c) => c.startsWith("eq_tail_session="));
    expect(clearLine).toBeTruthy();
    expect(clearLine).toContain("Max-Age=0");
  });

  it("callback prefers x-real-ip when x-forwarded-for is absent", async () => {
    const { app, db } = buildAuthApp();
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: {
        Cookie: cookieHeader({ oauth_state: "S" }),
        "x-real-ip": "192.0.2.55",
      },
    });
    expect(res.status).toBe(302);
    const upsertCall = db.calls.find((c) =>
      c.sql.includes("INSERT INTO tail.whitelist"),
    );
    expect(upsertCall?.values).toContain("192.0.2.55");
  });

  it("owner login with no client IP seals the session but skips the whitelist upsert", async () => {
    const { app, db } = buildAuthApp();
    const res = await fetchApp(app, "/api/auth/callback?code=X&state=S", {
      headers: { Cookie: cookieHeader({ oauth_state: "S" }) },
    });
    expect(res.status).toBe(302);
    expect(readSetCookie(res, "eq_tail_session")).toBeTruthy();
    // No upsert when we can't determine the IP.
    expect(
      db.calls.find((c) => c.sql.includes("INSERT INTO tail.whitelist")),
    ).toBeUndefined();
  });
});
