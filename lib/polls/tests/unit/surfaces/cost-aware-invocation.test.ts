import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("cost_aware_invocation", () => {
  describe("GET /api/poll/estimate", () => {
    it("returns 200 with cost estimate (default params)", async () => {
      const res = await app.request("/api/poll/estimate");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("preset");
      expect(body).toHaveProperty("total_models_in_roster");
      expect(body).toHaveProperty("estimated_models_invoked");
      expect(body).toHaveProperty("estimated_cost_usd");
      expect(body).toHaveProperty("max_cost_usd");
      expect(body).toHaveProperty("estimated_latency_ms");
      expect(body).toHaveProperty("max_latency_ms");
      expect(body).toHaveProperty("service_fee_rate");
    });

    it("returns numeric cost and latency values", async () => {
      const res = await app.request("/api/poll/estimate");
      const body = await res.json();
      expect(typeof body.estimated_cost_usd).toBe("number");
      expect(typeof body.max_cost_usd).toBe("number");
      expect(typeof body.estimated_latency_ms).toBe("number");
      expect(body.estimated_cost_usd).toBeGreaterThan(0);
      expect(body.total_models_in_roster).toBeGreaterThan(0);
    });

    it("accepts preset query parameter", async () => {
      const res = await app.request("/api/poll/estimate?preset=efficient");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.preset).toBe("efficient");
      expect(body.total_models_in_roster).toBeGreaterThan(0);
      // Latency scales dynamically with roster size: min(totalModels * 500, 15000)
      expect(body.estimated_latency_ms).toBeGreaterThan(0);
      expect(body.estimated_latency_ms).toBeLessThanOrEqual(15000);
    });

    it("treats unknown tag queries as valid (0 matches)", async () => {
      // In the tag-based system, any non-empty string is a valid tag query
      // that may match 0 models. Only empty queries are invalid.
      const res = await app.request("/api/poll/estimate?preset=nonexistent");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.preset).toBe("nonexistent");
      expect(body.total_models_in_roster).toBe(0);
      expect(body.estimated_cost_usd).toBe(0);
    });

    it("accepts options count parameter", async () => {
      const resBase = await app.request("/api/poll/estimate?options=2");
      const resMore = await app.request("/api/poll/estimate?options=10");
      expect(resBase.status).toBe(200);
      expect(resMore.status).toBe(200);
      const bodyBase = await resBase.json();
      const bodyMore = await resMore.json();
      // More options should cost more or equal
      expect(bodyMore.estimated_cost_usd).toBeGreaterThanOrEqual(bodyBase.estimated_cost_usd);
    });
  });
});
