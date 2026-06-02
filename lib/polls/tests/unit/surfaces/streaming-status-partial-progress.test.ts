import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";
import { POLL_QUESTION_MAX_LENGTH } from "../../../src/lib/poll-validation.js";

describe("streaming_status_partial_progress", () => {
  describe("POST /api/poll/stream", () => {
    it("returns 401 without auth", async () => {
      const res = await app.request("/api/poll/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which language is better?",
          options: ["Python", "TypeScript"],
        }),
      });
      expect(res.status).toBe(401);
    });

    it("returns 400 when question exceeds max length", async () => {
      process.env.E2E_TEST_MODE = "true";
      const { db, users } = await import("../../../src/db.js");
      const { sql } = await import("drizzle-orm");
      const [user] = await db.insert(users).values({
        auth0UserId: "test|stream-surface",
        email: "stream-surface@example.com",
      }).returning();
      const loginRes = await app.request("/api/auth/test-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: user.id, email: "stream-surface@example.com" }),
      });
      const cookie = loginRes.headers.get("Set-Cookie")!.split(";")[0];

      const res = await app.request("/api/poll/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          question: "s".repeat(POLL_QUESTION_MAX_LENGTH + 1),
          options: ["A", "B"],
        }),
      });
      expect(res.status).toBe(400);

      await db.execute(sql`DELETE FROM users WHERE auth0_user_id = 'test|stream-surface'`);
      process.env.E2E_TEST_MODE = "";
    });
  });
});
