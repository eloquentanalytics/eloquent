import { describe, it, expect, vi } from "vitest";

// Mock presets to avoid real HTTP fetch to LiteLLM proxy / model registry
vi.mock("../../../src/lib/dial/presets.js", () => ({
  DEFAULT_PRESET: "fast_and_cheap",
  getPreset: vi.fn().mockResolvedValue({
    description: "test preset",
    proposers: [
      { specialistId: "spec-1", modelId: "test/model-a" },
      { specialistId: "spec-2", modelId: "test/model-b" },
      { specialistId: "spec-3", modelId: "test/model-c" },
    ],
  }),
}));

import { app } from "../../../src/app.js";

describe("speculative_execution_dry_run", () => {
  describe("POST /api/poll/dry-run", () => {
    it("returns 200 with dry_run:true for unauthenticated requests (free validation endpoint)", async () => {
      const res = await app.request("/api/poll/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which database is better for analytics?",
          options: ["ClickHouse", "BigQuery"],
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.dry_run).toBe(true);
      expect(typeof body.valid).toBe("boolean");
      expect(Array.isArray(body.errors)).toBe(true);
      expect(body.estimates).toBeDefined();
    });

    it("returns valid:true and populated estimates for a well-formed unauthenticated request", async () => {
      const res = await app.request("/api/poll/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which approach is best?",
          options: ["Alpha", "Beta"],
          preset: "fast_and_cheap",
          confidence_threshold: 0.9,
          max_cost_usd: 0.5,
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.dry_run).toBe(true);
      expect(body.valid).toBe(true);
      expect(body.errors).toHaveLength(0);
      expect(body.estimates.total_models).toBe(3);
      expect(body.estimates.estimated_models_invoked).toBeGreaterThan(0);
      expect(body.estimates.estimated_cost_usd).toBeGreaterThanOrEqual(0);
    });

    it("returns 200 with validation errors for a malformed unauthenticated request", async () => {
      const res = await app.request("/api/poll/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "No options provided here",
          // options intentionally omitted
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.dry_run).toBe(true);
      expect(body.valid).toBe(false);
      expect(body.errors.length).toBeGreaterThan(0);
    });
  });
});
