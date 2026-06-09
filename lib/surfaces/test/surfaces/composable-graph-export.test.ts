/**
 * @surface composable_graph_export
 * @category speculative
 * @artifacts GET /api/graph/node-spec
 * @standard_refs LangChain Tool spec, OpenAPI 3.x, JSON Schema Draft-07
 *
 * Reference: eloquentpoll tests/unit/surfaces/composable-graph-export.test.ts
 * Adapted for eloquentsurfaces: manual registration pattern, tool name derived
 * from the first registered tool in the surfaces backend ("list_surfaces"), and
 * generic tool field assertions instead of poll-specific fields.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { createSurfacesBackend } from "../../src/backend.js";
import { composableGraphExportSurface } from "../../src/surfaces/composable_graph_export.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(composableGraphExportSurface);

  const app = new Hono();
  const backend = createSurfacesBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });
  return app;
}

describe("composable_graph_export", () => {
  describe("GET /api/graph/node-spec", () => {
    it("returns 200 with node specification", async () => {
      const app = makeApp();
      const res = await app.request("/api/graph/node-spec");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("json_schema");
      expect(body).toHaveProperty("openapi_ref");
      expect(body).toHaveProperty("langchain_tool");
    });

    it("json_schema has correct input/output structure for registered tools", async () => {
      const app = makeApp();
      const res = await app.request("/api/graph/node-spec");
      const body = await res.json();
      // The surfaces backend registers "list_surfaces" first; that becomes the node name.
      expect(body.json_schema.name).toBe("list_surfaces");
      expect(body.json_schema).toHaveProperty("input");
      expect(body.json_schema).toHaveProperty("output");
      expect(body.json_schema.input).toHaveProperty("type");
      expect(body.json_schema.output).toHaveProperty("type");
    });

    it("langchain_tool has name and parameters matching tool descriptors", async () => {
      const app = makeApp();
      const res = await app.request("/api/graph/node-spec");
      const body = await res.json();
      expect(body.langchain_tool.name).toBe("list_surfaces");
      expect(body.langchain_tool).toHaveProperty("description");
      expect(body.langchain_tool).toHaveProperty("parameters");
      expect(body.langchain_tool.parameters).toHaveProperty("type");
      expect(body.langchain_tool.parameters).toHaveProperty("properties");
    });

    it("openapi_ref points to the service's OpenAPI spec", async () => {
      const app = makeApp();
      const res = await app.request("/api/graph/node-spec");
      const body = await res.json();
      expect(body.openapi_ref).toContain("http://test.local");
      expect(body.openapi_ref).toContain("/api/openapi.json");
    });
  });
});
