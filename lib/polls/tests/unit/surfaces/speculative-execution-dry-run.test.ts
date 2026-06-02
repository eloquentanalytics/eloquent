import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("speculative_execution_dry_run", () => {
  describe("POST /api/poll/dry-run", () => {
    it("returns 401 without auth", async () => {
      const res = await app.request("/api/poll/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which database is better for analytics?",
          options: ["ClickHouse", "BigQuery"],
        }),
      });
      expect(res.status).toBe(401);
    });
  });
});
