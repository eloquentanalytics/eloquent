import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("feedback_loop_endpoint", () => {
  describe("POST /api/feedback", () => {
    it("returns 401 without auth", async () => {
      const res = await app.request("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ poll_id: "EP-2026-04-02-abc123" }),
      });
      expect(res.status).toBe(401);
    });
  });

  describe("GET /api/feedback/:pollId", () => {
    it("route exists and does not require auth (returns 200 or 500 depending on DB)", async () => {
      // This endpoint hits the real database. If the table exists, returns 200;
      // if the table is missing, the global error handler returns 500.
      // Either way, it should NOT return 401 (no auth required) or 404 (route exists).
      const res = await app.request("/api/feedback/EP-nonexistent");
      expect(res.status).not.toBe(401);
      expect(res.status).not.toBe(404);
      expect([200, 500]).toContain(res.status);
    });
  });
});
