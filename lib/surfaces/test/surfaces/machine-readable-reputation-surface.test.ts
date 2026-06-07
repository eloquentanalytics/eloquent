/**
 * Tests for machine_readable_reputation_surface
 *
 * Ported from eloquentpoll's machine-readable-reputation-surface.test.ts.
 * Uses registerSurface + mountAll directly so the speculative surface can be
 * exercised without modifying the builtinSurfaces list. "eloquent-poll"
 * replaced with "Test Service" throughout.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { machineReadableReputationSurface } from "../../src/surfaces/machine_readable_reputation_surface.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  registerSurface(machineReadableReputationSurface);

  const app = new Hono();
  mountAll(honoAdapter(app), {
    backend: { handlers: {} },
    config: { serviceName: "Test Service", baseUrl: "http://test.local" },
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });
  return app;
}

describe("machine_readable_reputation_surface", () => {
  describe("GET /api/reputation", () => {
    it("returns 200 with reputation metrics", async () => {
      const app = makeApp();
      const res = await app.request("/api/reputation");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.service).toBe("Test Service");
      expect(body).toHaveProperty("generated_at");
      expect(body).toHaveProperty("cache_ttl_seconds");
      expect(body).toHaveProperty("metrics");
      expect(body.metrics).toHaveProperty("total_polls");
      expect(body.metrics).toHaveProperty("success_rate");
      expect(body.metrics).toHaveProperty("status_breakdown");
      expect(body.metrics).toHaveProperty("avg_latency_ms");
    });

    it("status_breakdown has success/partial/failed", async () => {
      const app = makeApp();
      const res = await app.request("/api/reputation");
      const body = await res.json();
      expect(body.metrics.status_breakdown).toHaveProperty("success");
      expect(body.metrics.status_breakdown).toHaveProperty("partial");
      expect(body.metrics.status_breakdown).toHaveProperty("failed");
    });
  });

  describe("GET /api/reputation/models", () => {
    it("returns 200 with model-level reputation data", async () => {
      const app = makeApp();
      const res = await app.request("/api/reputation/models");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.service).toBe("Test Service");
      expect(body).toHaveProperty("generated_at");
      expect(body).toHaveProperty("sample_size");
      expect(Array.isArray(body.models)).toBe(true);
    });
  });
});
