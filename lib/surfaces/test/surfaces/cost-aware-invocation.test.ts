/**
 * @surface
 * pattern_id: cost_aware_invocation
 * category: emerging
 * user_types: [coding_agent]
 * description: "Cost and latency estimation endpoint that returns estimates without calling LLMs"
 * user_story: "As a budget-aware agent, I call GET /api/invoke/estimate before spending balance so I can compare presets and option counts, because I need cheap forecasts without invoking models."
 * artifacts: ["GET /api/invoke/estimate"]
 * detection_rule: "GET request to /api/invoke/estimate with query parameters"
 *
 * @tools
 * (none — this is a read-only estimation surface)
 *
 * @openapi
 * /api/invoke/estimate:
 *   get:
 *     operationId: getInvokeEstimate
 *     summary: Estimate tool invocation cost and latency
 *     tags: [Invocation]
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/backend.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { costAwareInvocationSurface } from "../../src/surfaces/cost_aware_invocation.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(costAwareInvocationSurface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    telemetry: defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  return app;
}

describe("cost_aware_invocation", () => {
  describe("GET /api/invoke/estimate", () => {
    it("returns 200 with cost estimate (default params)", async () => {
      const app = makeApp();
      const res = await app.request("/api/invoke/estimate");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("preset");
      expect(body).toHaveProperty("total_tools_available");
      expect(body).toHaveProperty("estimated_tools_invoked");
      expect(body).toHaveProperty("estimated_cost_usd");
      expect(body).toHaveProperty("max_cost_usd");
      expect(body).toHaveProperty("estimated_latency_ms");
      expect(body).toHaveProperty("max_latency_ms");
      expect(body).toHaveProperty("service_fee_rate");
    });

    it("returns numeric cost and latency values", async () => {
      const app = makeApp();
      const res = await app.request("/api/invoke/estimate");
      const body = await res.json();
      expect(typeof body.estimated_cost_usd).toBe("number");
      expect(typeof body.max_cost_usd).toBe("number");
      expect(typeof body.estimated_latency_ms).toBe("number");
      expect(body.estimated_cost_usd).toBeGreaterThan(0);
      expect(body.total_tools_available).toBeGreaterThan(0);
    });

    it("accepts preset query parameter", async () => {
      const app = makeApp();
      const res = await app.request("/api/invoke/estimate?preset=efficient");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.preset).toBe("efficient");
      expect(body.total_tools_available).toBeGreaterThan(0);
      // Latency scales dynamically with tool count: min(totalTools * 500, 15000)
      expect(body.estimated_latency_ms).toBeGreaterThan(0);
      expect(body.estimated_latency_ms).toBeLessThanOrEqual(15000);
    });

    it("treats unknown preset queries as valid (passthrough label only)", async () => {
      // The preset label is passed through for reference; actual tool count
      // comes from collectTools() and is independent of the preset string.
      const app = makeApp();
      const res = await app.request("/api/invoke/estimate?preset=nonexistent");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.preset).toBe("nonexistent");
      // The reference backend always has tools registered, so total_tools_available > 0.
      expect(body.total_tools_available).toBeGreaterThan(0);
    });

    it("accepts options count parameter", async () => {
      const app = makeApp();
      const resBase = await app.request("/api/invoke/estimate?options=2");
      const resMore = await app.request("/api/invoke/estimate?options=10");
      expect(resBase.status).toBe(200);
      expect(resMore.status).toBe(200);
      const bodyBase = await resBase.json();
      const bodyMore = await resMore.json();
      // More options should cost more or equal
      expect(bodyMore.estimated_cost_usd).toBeGreaterThanOrEqual(bodyBase.estimated_cost_usd);
    });
  });
});
