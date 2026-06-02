import { describe, it, expect, vi } from "vitest";
import { app } from "../../src/app.js";

describe("Error Handling", () => {
  it("poll rejects missing question (unauthenticated)", async () => {
    // Without auth, free handler processes the request and rejects missing question
    const res = await app.request("/api/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBeTruthy();
  });

  it("poll rejects question over max length (with test auth)", async () => {
    process.env.E2E_TEST_MODE = "true";
    const { db, users } = await import("../../src/db.js");
    const { POLL_QUESTION_MAX_LENGTH } = await import("../../src/lib/poll-validation.js");
    const [user] = await db.insert(users).values({
      auth0UserId: "test|error-long-q",
      email: "errorlongq@example.com",
    }).returning();

    const loginRes = await app.request("/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: user.id, email: "errorlongq@example.com" }),
    });
    const cookie = loginRes.headers.get("Set-Cookie")!.split(";")[0];

    const longQ = "z".repeat(POLL_QUESTION_MAX_LENGTH + 1);
    const res = await app.request("/api/poll", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({
        question: longQ,
        options: ["Python", "JavaScript"],
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/100000/);

    const { sql } = await import("drizzle-orm");
    await db.execute(sql`DELETE FROM users WHERE auth0_user_id = 'test|error-long-q'`);
    process.env.E2E_TEST_MODE = "";
  });

  it("poll rejects question too short (with test auth)", async () => {
    process.env.E2E_TEST_MODE = "true";
    // Create test user and login
    const { db, users } = await import("../../src/db.js");
    const [user] = await db.insert(users).values({
      auth0UserId: "test|error-test-user",
      email: "errortest@example.com",
    }).returning();

    const loginRes = await app.request("/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: user.id, email: "errortest@example.com" }),
    });
    const cookie = loginRes.headers.get("Set-Cookie")!.split(";")[0];

    const res = await app.request("/api/poll", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({ question: "short" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("at least 10");

    // Cleanup
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`DELETE FROM users WHERE auth0_user_id = 'test|error-test-user'`);
    process.env.E2E_TEST_MODE = "";
  });

  it("poll rejects invalid confidence_threshold (with test auth)", async () => {
    process.env.E2E_TEST_MODE = "true";
    const { db, users } = await import("../../src/db.js");
    const [user] = await db.insert(users).values({
      auth0UserId: "test|error-conf-user",
      email: "errorconf@example.com",
    }).returning();

    const loginRes = await app.request("/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: user.id, email: "errorconf@example.com" }),
    });
    const cookie = loginRes.headers.get("Set-Cookie")!.split(";")[0];

    const res = await app.request("/api/poll", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({
        question: "What is the best language?",
        options: ["Python", "JavaScript"],
        confidence_threshold: 1.5,
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("confidence_threshold");

    const { sql } = await import("drizzle-orm");
    await db.execute(sql`DELETE FROM users WHERE auth0_user_id = 'test|error-conf-user'`);
    process.env.E2E_TEST_MODE = "";
  });

  it("poll rejects invalid max_cost_usd (with test auth)", async () => {
    process.env.E2E_TEST_MODE = "true";
    const { db, users } = await import("../../src/db.js");
    const [user] = await db.insert(users).values({
      auth0UserId: "test|error-cost-user",
      email: "errorcost@example.com",
    }).returning();

    const loginRes = await app.request("/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: user.id, email: "errorcost@example.com" }),
    });
    const cookie = loginRes.headers.get("Set-Cookie")!.split(";")[0];

    const res = await app.request("/api/poll", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({
        question: "What is the best language?",
        options: ["Python", "JavaScript"],
        max_cost_usd: -1,
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("max_cost_usd");

    const { sql } = await import("drizzle-orm");
    await db.execute(sql`DELETE FROM users WHERE auth0_user_id = 'test|error-cost-user'`);
    process.env.E2E_TEST_MODE = "";
  });

  it("poll accepts prompt as backward-compat alias for question (with auth)", async () => {
    process.env.E2E_TEST_MODE = "true";
    const { db, users } = await import("../../src/db.js");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`DELETE FROM users WHERE auth0_user_id = 'test|error-prompt-alias'`);
    const [user] = await db.insert(users).values({
      auth0UserId: "test|error-prompt-alias",
      email: "errorpromptalias@example.com",
    }).returning();
    const loginRes = await app.request("/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: user.id, email: "errorpromptalias@example.com" }),
    });
    const cookie = loginRes.headers.get("Set-Cookie")!.split(";")[0];

    // Mock fetch so the poll doesn't hang waiting for LiteLLM
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "test mock" }), { status: 500, headers: { "Content-Type": "application/json" } })
    );

    // prompt should be accepted as alias for question — should not get 400 validation error for missing question
    const res = await app.request("/api/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ prompt: "What is the best language for web development?", options: ["Python", "JS"] }),
    });
    // Expects 200 or 500 (poll execution), NOT 400 (missing question)
    expect(res.status).not.toBe(400);

    fetchSpy.mockRestore();
    await db.execute(sql`DELETE FROM users WHERE auth0_user_id = 'test|error-prompt-alias'`);
    process.env.E2E_TEST_MODE = "";
  });

  it("security headers are set", async () => {
    const res = await app.request("/api/health");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    const csp = res.headers.get("Content-Security-Policy") || "";
    expect(csp).toContain("fonts.googleapis.com");
    expect(csp).toContain("fonts.gstatic.com");
  });

  it("returns 413 when JSON body exceeds limit", async () => {
    const padding = "p".repeat(150_000);
    const raw = JSON.stringify({ question: padding, options: ["a", "b"] });
    // Explicit Content-Length triggers body-limit fast path before any handler reads the body
    const res = await app.request("/api/poll", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(raw, "utf8")),
      },
      body: raw,
    });
    expect(res.status).toBe(413);
    const body = await res.json();
    expect(body.error).toBe("Payload too large");
  });

  it("results 404 for nonexistent result", async () => {
    const res = await app.request("/api/results/EP-9999-01-01-zzzzzz");
    expect(res.status).toBe(404);
  });
});
