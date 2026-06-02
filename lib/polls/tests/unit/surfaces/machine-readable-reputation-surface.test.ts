import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("machine_readable_reputation_surface", () => {
  describe("GET /api/reputation", () => {
    it("returns 200 with reputation metrics", async () => {
      const res = await app.request("/api/reputation");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.service).toBe("eloquent-poll");
      expect(body).toHaveProperty("generated_at");
      expect(body).toHaveProperty("cache_ttl_seconds");
      expect(body).toHaveProperty("metrics");
      expect(body.metrics).toHaveProperty("total_polls");
      expect(body.metrics).toHaveProperty("success_rate");
      expect(body.metrics).toHaveProperty("status_breakdown");
      expect(body.metrics).toHaveProperty("avg_latency_ms");
    });

    it("status_breakdown has success/partial/failed", async () => {
      const res = await app.request("/api/reputation");
      const body = await res.json();
      expect(body.metrics.status_breakdown).toHaveProperty("success");
      expect(body.metrics.status_breakdown).toHaveProperty("partial");
      expect(body.metrics.status_breakdown).toHaveProperty("failed");
    });
  });

  describe("GET /api/reputation/models", () => {
    it("returns 200 with model-level reputation data", async () => {
      const res = await app.request("/api/reputation/models");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.service).toBe("eloquent-poll");
      expect(body).toHaveProperty("generated_at");
      expect(body).toHaveProperty("sample_size");
      expect(Array.isArray(body.models)).toBe(true);
    });
  });
});
