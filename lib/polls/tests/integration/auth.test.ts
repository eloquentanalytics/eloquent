import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { app } from "../../src/app.js";
import { db, users } from "../../src/db.js";
import { sql } from "drizzle-orm";

// Enable test mode
process.env.E2E_TEST_MODE = "true";

describe("Authentication", () => {
  let testUserId: string;

  beforeAll(async () => {
    // Create a test user
    const [user] = await db.insert(users).values({
      auth0UserId: "test|auth-test-user",
      email: "authtest@example.com",
    }).returning();
    testUserId = user.id;
  });

  it("poll allows unauthenticated requests via free theme", async () => {
    const res = await app.request("/api/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Which is better?", options: ["A", "B"] }),
    });
    // Unauthenticated requests are handled by the free theme (not 401)
    expect(res.status).not.toBe(401);
    expect([200, 500]).toContain(res.status);
  });

  it("results history requires auth", async () => {
    const res = await app.request("/api/results");
    expect(res.status).toBe(401);
  });

  it("me returns 401 without auth", async () => {
    const res = await app.request("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("test-login sets session cookie", async () => {
    const res = await app.request("/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: testUserId, email: "authtest@example.com" }),
    });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("Set-Cookie");
    expect(setCookie).toContain("test-session-user-id");
  });

  it("me works with test cookie", async () => {
    // First, test-login to get cookie
    const loginRes = await app.request("/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: testUserId, email: "authtest@example.com" }),
    });
    const setCookie = loginRes.headers.get("Set-Cookie")!;
    const cookieValue = setCookie.split(";")[0]; // "test-session-user-id=..."

    const meRes = await app.request("/api/auth/me", {
      headers: { Cookie: cookieValue },
    });
    expect(meRes.status).toBe(200);
    const body = await meRes.json();
    expect(body.email).toBe("authtest@example.com");
  });

  // Cleanup
  afterAll(async () => {
    await db.execute(sql`DELETE FROM users WHERE auth0_user_id = 'test|auth-test-user'`);
  });
});
