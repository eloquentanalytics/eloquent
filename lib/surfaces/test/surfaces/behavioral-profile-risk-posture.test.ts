/**
 * @surface
 * pattern_id: behavioral_profile_risk_posture
 * category: speculative
 * user_types: [coding_agent]
 * description: "Named profiles (conservative, balanced, quick) mapping to preset+threshold+cost for simplified invocation"
 * user_story: "As a planning agent, I GET /api/profiles to choose conservative, balanced, or quick bundles so I trade cost for accuracy without hand-tuning preset, threshold, and max_cost fields on every call."
 * artifacts: ["GET /api/profiles"]
 * detection_rule: "GET request to /api/profiles"
 *
 * @tools
 * (none — this is a document surface)
 *
 * @openapi
 * /api/profiles:
 *   get:
 *     operationId: getProfiles
 *     summary: List behavioral profiles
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
import { behavioralProfileRiskPostureSurface } from "../../src/surfaces/behavioral_profile_risk_posture.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(behavioralProfileRiskPostureSurface);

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

describe("behavioral_profile_risk_posture", () => {
  describe("GET /api/profiles", () => {
    it("returns 200 with profiles", async () => {
      const app = makeApp();
      const res = await app.request("/api/profiles");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.profiles)).toBe(true);
      expect(body.profiles.length).toBe(3);
    });

    it("contains conservative, balanced, and quick profiles", async () => {
      const app = makeApp();
      const res = await app.request("/api/profiles");
      const body = await res.json();
      const ids = body.profiles.map((p: { id: string }) => p.id);
      expect(ids).toContain("conservative");
      expect(ids).toContain("balanced");
      expect(ids).toContain("quick");
    });

    it("each profile has required fields", async () => {
      const app = makeApp();
      const res = await app.request("/api/profiles");
      const body = await res.json();
      for (const profile of body.profiles) {
        expect(profile).toHaveProperty("id");
        expect(profile).toHaveProperty("name");
        expect(profile).toHaveProperty("description");
        expect(profile).toHaveProperty("preset");
        expect(profile).toHaveProperty("confidence_threshold");
        expect(profile).toHaveProperty("max_cost_usd");
        expect(typeof profile.confidence_threshold).toBe("number");
        expect(typeof profile.max_cost_usd).toBe("number");
      }
    });

    it("conservative profile has highest cost and threshold", async () => {
      const app = makeApp();
      const res = await app.request("/api/profiles");
      const body = await res.json();
      const conservative = body.profiles.find((p: { id: string }) => p.id === "conservative");
      const quick = body.profiles.find((p: { id: string }) => p.id === "quick");
      expect(conservative.confidence_threshold).toBeGreaterThan(quick.confidence_threshold);
      expect(conservative.max_cost_usd).toBeGreaterThan(quick.max_cost_usd);
    });

    it("includes usage instructions", async () => {
      const app = makeApp();
      const res = await app.request("/api/profiles");
      const body = await res.json();
      expect(body).toHaveProperty("usage");
      expect(body.usage).toContain("profile");
    });
  });
});
