/**
 * @surface
 * pattern_id: tool_execution_service
 * category: standard
 * user_types: [coding_agent]
 * description: "Authenticated tool-execution service: checks balance, dispatches tool call, records usage"
 * user_story: "As an authenticated agent, I POST to /api/invoke with a tool name and arguments so I can run backend tools on demand, because the service enforces balance checks and usage metering so I get predictable cost control and auditability."
 * artifacts: ["POST /api/invoke", "GET /api/results/:id"]
 * detection_rule: "POST request to /api/invoke with JSON body containing tool and args fields"
 *
 * @tools
 * (none — declaration-only; routing is handled by reference_tool_invocation)
 *
 * @note
 * Ported from eloquentpoll poll-service. The original test suite was tightly
 * coupled to DB, Stripe, and model-selector mocks that live in the host
 * application layer. This surface is declaration-only: the balance check,
 * tool dispatch, and usage metering logic all belong to the Backend, not here.
 * Tests verify surface registration and metadata correctness via /api/surfaces.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/backend.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { toolExecutionServiceSurface } from "../../src/surfaces/tool_execution_service.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(toolExecutionServiceSurface);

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

describe("tool_execution_service", () => {
  let app: Hono;

  beforeEach(() => {
    app = makeApp();
  });

  describe("surface registration", () => {
    it("is registered and appears in /api/surfaces", async () => {
      const res = await app.request("/api/surfaces");
      expect(res.status).toBe(200);
      const body = await res.json() as { pattern_id: string }[];
      const ids = body.map((s) => s.pattern_id);
      expect(ids).toContain("tool_execution_service");
    });

    it("has category: standard", async () => {
      const res = await app.request("/api/surfaces");
      const body = await res.json() as { pattern_id: string; category: string }[];
      const surface = body.find((s) => s.pattern_id === "tool_execution_service");
      expect(surface).toBeDefined();
      expect(surface!.category).toBe("standard");
    });

    it("has user_types: [coding_agent]", async () => {
      const res = await app.request("/api/surfaces");
      const body = await res.json() as { pattern_id: string; user_types: string[] }[];
      const surface = body.find((s) => s.pattern_id === "tool_execution_service");
      expect(surface).toBeDefined();
      expect(surface!.user_types).toEqual(["coding_agent"]);
    });

    it("has non-empty description, user_story, and artifacts", async () => {
      const res = await app.request("/api/surfaces");
      const body = await res.json() as {
        pattern_id: string;
        description: string;
        user_story: string;
        artifacts: string[];
      }[];
      const surface = body.find((s) => s.pattern_id === "tool_execution_service");
      expect(surface).toBeDefined();
      expect(surface!.description.length).toBeGreaterThan(0);
      expect(surface!.user_story.length).toBeGreaterThan(0);
      expect(Array.isArray(surface!.artifacts)).toBe(true);
      expect(surface!.artifacts.length).toBeGreaterThan(0);
    });

    it("documents POST /api/invoke in artifacts", async () => {
      const res = await app.request("/api/surfaces");
      const body = await res.json() as { pattern_id: string; artifacts: string[] }[];
      const surface = body.find((s) => s.pattern_id === "tool_execution_service");
      expect(surface).toBeDefined();
      expect(surface!.artifacts).toContain("POST /api/invoke");
    });

    it("documents GET /api/results/:id in artifacts", async () => {
      const res = await app.request("/api/surfaces");
      const body = await res.json() as { pattern_id: string; artifacts: string[] }[];
      const surface = body.find((s) => s.pattern_id === "tool_execution_service");
      expect(surface).toBeDefined();
      expect(surface!.artifacts).toContain("GET /api/results/:id");
    });

    it("has standard_refs including OpenAPI 3.1", async () => {
      const res = await app.request("/api/surfaces");
      const body = await res.json() as { pattern_id: string; standard_refs?: string[] }[];
      const surface = body.find((s) => s.pattern_id === "tool_execution_service");
      expect(surface).toBeDefined();
      expect(Array.isArray(surface!.standard_refs)).toBe(true);
      expect(surface!.standard_refs).toContain("OpenAPI 3.1");
    });

    it("has a detection_rule describing the POST /api/invoke pattern", async () => {
      const res = await app.request("/api/surfaces");
      const body = await res.json() as { pattern_id: string; detection_rule: string }[];
      const surface = body.find((s) => s.pattern_id === "tool_execution_service");
      expect(surface).toBeDefined();
      expect(surface!.detection_rule.length).toBeGreaterThan(0);
      expect(surface!.detection_rule.toLowerCase()).toContain("/api/invoke");
    });
  });
});
