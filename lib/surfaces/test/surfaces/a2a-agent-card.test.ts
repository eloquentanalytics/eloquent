/**
 * @surface
 * pattern_id: a2a_agent_card
 * category: emerging
 * user_types: [coding_agent]
 * description: "A2A agent card at /.well-known/agent.json (and agent-card.json alias)"
 * user_story: "As an A2A client, I fetch /.well-known/agent.json to discover the agent's skills, auth, and I/O modes, because the A2A protocol standardizes agent discovery."
 * artifacts: ["GET /.well-known/agent.json", "GET /.well-known/agent-card.json"]
 * detection_rule: "GET request to /.well-known/agent.json or /.well-known/agent-card.json"
 * standard_refs: ["Google A2A Protocol"]
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { defaultSink } from "../../src/telemetry.js";
import { createSurfacesBackend } from "../../src/backend.js";
import { edgeErrorHandler } from "../../src/errors.js";
import { a2aAgentCardSurface } from "../../src/surfaces/a2a_agent_card.js";
import { a2aDelegationSurface } from "../../src/surfaces/a2a_delegation_surface.js";
import type { Principal } from "../../src/types.js";

const BASE_CONFIG = {
  serviceName: "Test Service",
  baseUrl: "http://test.local",
  contact: "ops@test.local",
  authServer: "https://auth.test.local",
} as const;

function makeAppWithSurfaces(...surfaces: Parameters<typeof registerSurface>[0][]) {
  resetSurfaces();
  for (const surface of surfaces) registerSurface(surface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createSurfacesBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: BASE_CONFIG,
    telemetry: defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  return app;
}

describe("a2a_agent_card", () => {
  describe("GET /.well-known/agent.json", () => {
    it("returns 200 with agent card containing service name and version", async () => {
      const app = makeAppWithSurfaces(a2aAgentCardSurface);
      const res = await app.request("/.well-known/agent.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.name).toBe("Test Service");
      expect(body.version).toBe("1.0.0");
    });

    it("includes capabilities and authentication schemes", async () => {
      const app = makeAppWithSurfaces(a2aAgentCardSurface);
      const res = await app.request("/.well-known/agent.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.capabilities.streaming).toBe(false);
      expect(body.capabilities.pushNotifications).toBe(false);
      expect(body.authentication.schemes).toContain("bearer");
    });

    it("includes skills derived from registered tools", async () => {
      const app = makeAppWithSurfaces(a2aAgentCardSurface);
      const res = await app.request("/.well-known/agent.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.skills)).toBe(true);
    });

    it("sets Cache-Control header for public caching", async () => {
      const app = makeAppWithSurfaces(a2aAgentCardSurface);
      const res = await app.request("/.well-known/agent.json");
      expect(res.headers.get("cache-control")).toContain("max-age=86400");
    });
  });

  describe("GET /.well-known/agent-card.json", () => {
    it("serves the same card payload as the canonical path", async () => {
      const app = makeAppWithSurfaces(a2aAgentCardSurface);
      const canonical = await (await app.request("/.well-known/agent.json")).json();
      const alias = await (await app.request("/.well-known/agent-card.json")).json();
      expect(alias).toEqual(canonical);
    });
  });

  describe("de-shadowing: delegation surface must NOT own /.well-known/agent.json", () => {
    it("delegation surface alone does NOT serve /.well-known/agent.json (no shadow mount)", async () => {
      // Register ONLY the delegation surface — no agent card surface.
      // After the fix, the delegation surface must not mount this path.
      const app = makeAppWithSurfaces(a2aDelegationSurface);
      const res = await app.request("/.well-known/agent.json");
      // Should 404 because only the card surface owns this path.
      expect(res.status).toBe(404);
    });

    it("when both surfaces registered, card surface wins /.well-known/agent.json (card description, not delegation description)", async () => {
      // builtinSurfaces registers a2aAgentCardSurface BEFORE a2aDelegationSurface,
      // so registering card first, then delegation — card must still own the path.
      const app = makeAppWithSurfaces(a2aAgentCardSurface, a2aDelegationSurface);
      const res = await app.request("/.well-known/agent.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      // The card surface description — NOT the delegation surface description.
      // After fix: delegation must not mount this path at all.
      expect(body.description).not.toContain("task delegation");
    });
  });
});
