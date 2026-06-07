/**
 * @surface
 * pattern_id: a2a_delegation_surface
 * category: standard
 * user_types: [coding_agent]
 * description: "Google A2A agent card and task endpoint for agent-to-agent delegation"
 * user_story: "As a delegating agent on Google A2A, I fetch the agent card and POST tasks to the standard endpoint so I hand off work using the same protocol as other agents, because my orchestrator expects A2A-shaped discovery and execution."
 * artifacts: ["GET /.well-known/agent.json", "POST /api/a2a/tasks/send"]
 * detection_rule: "GET request to /.well-known/agent.json or POST to /api/a2a/tasks/send"
 * standard_refs: ["Google A2A Protocol"]
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/backend.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { a2aDelegationSurface } from "../../src/surfaces/a2a_delegation_surface.js";
import type { Principal } from "../../src/types.js";

function makeApp(resolvePrincipal?: () => Promise<Principal>) {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(a2aDelegationSurface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: {
      serviceName: "Test Service",
      baseUrl: "http://test.local",
      contact: "ops@test.local",
      authServer: "https://auth.test.local",
    },
    telemetry: defaultSink,
    resolvePrincipal: resolvePrincipal ?? (async (): Promise<Principal> => ({ kind: "anonymous" })),
  });

  return app;
}

describe("a2a_delegation_surface", () => {
  describe("GET /.well-known/agent.json", () => {
    it("returns 200 with agent card containing service name and version", async () => {
      const app = makeApp();
      const res = await app.request("/.well-known/agent.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.name).toBe("Test Service");
      expect(body.version).toBe("1.0.0");
    });

    it("includes capabilities and authentication schemes", async () => {
      const app = makeApp();
      const res = await app.request("/.well-known/agent.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.capabilities).toHaveProperty("streaming");
      expect(body.capabilities).toHaveProperty("pushNotifications");
      expect(body.capabilities.streaming).toBe(false);
      expect(body.capabilities.pushNotifications).toBe(false);
      // authServer is configured in makeApp, so bearer should appear
      expect(body.authentication.schemes).toContain("bearer");
    });

    it("includes skills derived from registered tools", async () => {
      const app = makeApp();
      const res = await app.request("/.well-known/agent.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.skills).toBeInstanceOf(Array);
      expect(body.skills.length).toBeGreaterThan(0);
      // Reference backend registers "mirror" and "llm" tools
      const mirrorSkill = body.skills.find((s: { id: string }) => s.id === "mirror");
      expect(mirrorSkill).toBeDefined();
      expect(mirrorSkill.name).toBe("mirror");
      expect(mirrorSkill).toHaveProperty("description");
    });
  });

  describe("POST /api/a2a/tasks/send", () => {
    it("returns 401 without authentication when authServer is configured", async () => {
      const app = makeApp();
      const res = await app.request("/api/a2a/tasks/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "task-1",
          message: { parts: [{ type: "text", text: "{}" }] },
        }),
      });
      expect(res.status).toBe(401);
    });

    it("accepts a valid A2A task-send request and dispatches to the correct tool", async () => {
      const app = makeApp(async (): Promise<Principal> => ({ kind: "agent", id: "agent-123" }));
      const res = await app.request("/api/a2a/tasks/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "task-2",
          message: {
            role: "user",
            parts: [{ type: "text", text: JSON.stringify({ hello: "world" }) }],
          },
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.id).toBe("task-2");
      expect(body.status.state).toBe("completed");
      expect(body.artifacts).toBeInstanceOf(Array);
      expect(body.artifacts.length).toBeGreaterThan(0);
      expect(body.artifacts[0]).toHaveProperty("name");
      expect(body.artifacts[0].parts[0].type).toBe("text");
    });
  });
});
