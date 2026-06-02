import { describe, it, expect, vi } from "vitest";

// Mock registry to avoid real HTTP fetch to LiteLLM proxy during tests
vi.mock("../../../src/lib/dial/registry.js", () => ({
  fetchFreeVariantProposers: vi.fn().mockResolvedValue(null),
  _resetRegistryCache: vi.fn(),
}));

import { app } from "../../../src/app.js";
import { POLL_QUESTION_MAX_LENGTH } from "../../../src/lib/poll-validation.js";

describe("zero_context_invocation", () => {
  describe("POST /api/poll", () => {
    it("accepts unauthenticated requests via free theme (returns 200 or 500)", async () => {
      const res = await app.request("/api/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "Which is better?", options: ["A", "B"] }),
      });
      // No longer 401 — unauthenticated requests use the free theme.
      // Result is 200 (poll ran) or 500 (LLM backend unavailable in tests).
      expect(res.status).not.toBe(401);
      expect([200, 500]).toContain(res.status);
      if (res.status === 200) {
        const body = await res.json();
        expect(body.poll_id).toBeDefined();
        expect(body.poll_id).toMatch(/^EP-/);
        expect(body.result_url).toBeDefined();
        expect(body.result_url).toContain(body.poll_id);
      }
    });

    it("rejects unauthenticated request with non-free theme", async () => {
      const res = await app.request("/api/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "Which is better?", options: ["A", "B"], theme: "search" }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/requires authentication/i);
    });

    it("rejects unauthenticated request when question exceeds free theme limit (1000 chars)", async () => {
      const res = await app.request("/api/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "q".repeat(1001), options: ["A", "B"] }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/1000/);
    });

    it("returns 400 when question exceeds max length", async () => {
      process.env.E2E_TEST_MODE = "true";
      const { db, users } = await import("../../../src/db.js");
      const { sql } = await import("drizzle-orm");
      const [user] = await db.insert(users).values({
        auth0UserId: "test|quick-surface",
        email: "quick-surface@example.com",
      }).returning();
      const loginRes = await app.request("/api/auth/test-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: user.id, email: "quick-surface@example.com" }),
      });
      const cookie = loginRes.headers.get("Set-Cookie")!.split(";")[0];

      const res = await app.request("/api/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          question: "q".repeat(POLL_QUESTION_MAX_LENGTH + 1),
          options: ["A", "B"],
        }),
      });
      expect(res.status).toBe(400);

      await db.execute(sql`DELETE FROM users WHERE auth0_user_id = 'test|quick-surface'`);
      process.env.E2E_TEST_MODE = "";
    });

    it("returns 400 for q-only when question has no preset options", async () => {
      process.env.E2E_TEST_MODE = "true";
      const { db, users } = await import("../../../src/db.js");
      const { sql } = await import("drizzle-orm");
      const [user] = await db.insert(users).values({
        auth0UserId: "test|quick-qonly",
        email: "quick-qonly@example.com",
      }).returning();
      const loginRes = await app.request("/api/auth/test-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: user.id, email: "quick-qonly@example.com" }),
      });
      const cookie = loginRes.headers.get("Set-Cookie")!.split(";")[0];

      const res = await app.request("/api/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ question: "Unknown question without preset?" }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/preset|options|poll/i);

      await db.execute(sql`DELETE FROM users WHERE auth0_user_id = 'test|quick-qonly'`);
      process.env.E2E_TEST_MODE = "";
    });
  });
});
