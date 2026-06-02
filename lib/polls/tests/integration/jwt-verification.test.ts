import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

// Mock jose — hoisted before imports so createRemoteJWKSet at module level uses the mock
vi.mock("jose", () => ({
  jwtVerify: vi.fn(),
  createRemoteJWKSet: vi.fn(() => "mock-jwks"),
}));

import { jwtVerify } from "jose";
import { app } from "../../src/app.js";
import { db, users } from "../../src/db.js";
import { sql } from "drizzle-orm";

const mockJwtVerify = vi.mocked(jwtVerify);

function mockTokenExchange(idToken = "mock.jwt.token") {
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(JSON.stringify({ id_token: idToken, access_token: "mock-access" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
  );
}

describe("JWT Verification (auth callback)", () => {
  const testState = "test-state-abc123";

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM users WHERE auth0_user_id LIKE 'google-oauth2|jwt-test%'`);
  });

  it("accepts valid JWT and creates session + user", async () => {
    mockTokenExchange();
    mockJwtVerify.mockResolvedValueOnce({
      payload: {
        sub: "google-oauth2|jwt-test-valid",
        email: "jwtvalid@example.com",
        name: "JWT Valid User",
      },
      protectedHeader: { alg: "RS256" },
    } as never);

    const res = await app.request(
      `/api/auth/callback?code=test-code&state=${testState}`,
      { headers: { Cookie: `oauth_state=${testState}` } }
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/dashboard");

    // Verify jwtVerify was called with correct issuer and audience
    expect(mockJwtVerify).toHaveBeenCalledOnce();
    const [, , options] = mockJwtVerify.mock.calls[0];
    expect(options).toMatchObject({
      issuer: expect.stringContaining("https://"),
      audience: expect.any(String),
    });

    // Verify user was created in DB
    const [user] = await db
      .select()
      .from(users)
      .where(sql`auth0_user_id = 'google-oauth2|jwt-test-valid'`);
    expect(user).toBeTruthy();
    expect(user.email).toBe("jwtvalid@example.com");
  });

  it("returns 401 when JWT signature verification fails", async () => {
    mockTokenExchange();
    mockJwtVerify.mockRejectedValueOnce(new Error("invalid signature"));

    const res = await app.request(
      `/api/auth/callback?code=test-code&state=${testState}`,
      { headers: { Cookie: `oauth_state=${testState}` } }
    );

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Invalid ID token");
  });

  it("returns 401 when JWT audience/issuer validation fails", async () => {
    mockTokenExchange();
    mockJwtVerify.mockRejectedValueOnce(new Error("unexpected \"aud\" claim value"));

    const res = await app.request(
      `/api/auth/callback?code=test-code&state=${testState}`,
      { headers: { Cookie: `oauth_state=${testState}` } }
    );

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Invalid ID token");
  });

  it("returns 403 when OAuth state does not match (CSRF)", async () => {
    const res = await app.request(
      `/api/auth/callback?code=test-code&state=wrong-state`,
      { headers: { Cookie: `oauth_state=${testState}` } }
    );

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe("Invalid OAuth state");
    // jwtVerify should never be reached
    expect(mockJwtVerify).not.toHaveBeenCalled();
  });

  it("returns 401 when Auth0 token exchange fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Unauthorized", { status: 401 })
    );

    const res = await app.request(
      `/api/auth/callback?code=bad-code&state=${testState}`,
      { headers: { Cookie: `oauth_state=${testState}` } }
    );

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Authentication failed");
    expect(mockJwtVerify).not.toHaveBeenCalled();
  });

  it("returns 400 when authorization code is missing", async () => {
    const res = await app.request(
      `/api/auth/callback?state=${testState}`,
      { headers: { Cookie: `oauth_state=${testState}` } }
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Missing authorization code");
  });
});
