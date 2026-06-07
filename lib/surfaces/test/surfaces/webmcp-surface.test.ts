/**
 * @surface
 * pattern_id: webmcp_surface
 * category: speculative
 * user_types: [browser_agent]
 * description: "WebMCP browser API exposing tools via navigator.modelContext for in-browser AI agents"
 * user_story: "As an AI agent running in a browser (e.g., Chrome's built-in AI), I access navigator.modelContext to discover and invoke site tools directly without API keys or authentication flows, because WebMCP standardizes browser-native tool exposure."
 * artifacts: ["JavaScript: navigator.modelContext.registerTool()"]
 * detection_rule: "Browser detects WebMCP tools via navigator.modelContext API"
 *
 * @tools
 * (none — this is a document surface)
 *
 * @openapi
 * /webmcp.js:
 *   get:
 *     operationId: getWebMcpScript
 *     summary: WebMCP initialization script
 *     tags: [Discovery]
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/app.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { webmcpSurface } from "../../src/surfaces/webmcp_surface.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(webmcpSurface);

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

describe("webmcp_surface", () => {
  describe("GET /webmcp.js", () => {
    it("returns WebMCP initialization script", async () => {
      const app = makeApp();
      const res = await app.request("/webmcp.js");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("application/javascript");
      const body = await res.text();
      expect(body).toContain("navigator.modelContext");
      expect(body).toContain("provideContext");
      expect(body).toContain("[WebMCP]");
    });

    it("includes tool definitions derived from registered tools (mirror, llm)", async () => {
      const app = makeApp();
      const res = await app.request("/webmcp.js");
      const body = await res.text();
      expect(body).toContain("mirror");
      expect(body).toContain("llm");
      expect(body).toContain("inputSchema");
    });

    it("includes source information with service name", async () => {
      const app = makeApp();
      const res = await app.request("/webmcp.js");
      const body = await res.text();
      expect(body).toContain("Test Service");
    });

    it("gracefully handles missing WebMCP API in browser", async () => {
      const app = makeApp();
      const res = await app.request("/webmcp.js");
      const body = await res.text();
      expect(body).toContain("navigator.modelContext not available");
      expect(body).toContain("browser may not support WebMCP");
    });

    it("has correct cache headers", async () => {
      const app = makeApp();
      const res = await app.request("/webmcp.js");
      expect(res.headers.get("Cache-Control")).toContain("public");
      expect(res.headers.get("Cache-Control")).toContain("max-age=3600");
    });
  });
});
