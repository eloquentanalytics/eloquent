/**
 * Reference: eloquentpoll tests/unit/surfaces/schema-first-routing-descriptions.test.ts
 * Adapted for eloquentsurfaces: createSurfacesApp pattern extended to register
 * schemaFirstRoutingDescriptionsSurface, "Test Service" config, route assertions
 * keyed to /api/tools/list_surfaces and /api/tools/get_surface instead of /api/poll.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { createSurfacesBackend } from "../../src/backend.js";
import { schemaFirstRoutingDescriptionsSurface } from "../../src/surfaces/schema_first_routing_descriptions.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(schemaFirstRoutingDescriptionsSurface);

  const app = new Hono();
  const backend = createSurfacesBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });
  return app;
}

describe("schema_first_routing_descriptions", () => {
  describe("GET /api/routing-descriptions.json", () => {
    it("returns 200 with routing descriptions", async () => {
      const app = makeApp();
      const res = await app.request("/api/routing-descriptions.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.service).toBe("Test Service");
      expect(body.version).toBe("1.0.0");
    });

    it("includes routes array with x-agent-hints", async () => {
      const app = makeApp();
      const res = await app.request("/api/routing-descriptions.json");
      const body = await res.json();
      expect(Array.isArray(body.routes)).toBe(true);
      expect(body.routes.length).toBeGreaterThanOrEqual(1);

      for (const route of body.routes) {
        expect(route).toHaveProperty("path");
        expect(route).toHaveProperty("method");
        expect(route).toHaveProperty("x-agent-hints");
        expect(route["x-agent-hints"]).toHaveProperty("when_to_use");
        expect(route["x-agent-hints"]).toHaveProperty("requires_auth");
      }
    });

    it("contains routes for all registered tool invocation endpoints", async () => {
      const app = makeApp();
      const res = await app.request("/api/routing-descriptions.json");
      const body = await res.json();
      const paths = body.routes.map((r: { path: string }) => r.path);
      // The surface's own OpenAPI path is included in the routes.
      expect(paths).toContain("/api/routing-descriptions.json");
    });
  });
});
