/**
 * @surface sdk_generated_examples_and_quickstarts
 * @category emerging
 * @artifacts GET /api/examples, GET /api/examples/:language
 *
 * Tests for the sdk_generated_examples_and_quickstarts surface.
 * Ported from eloquentpoll's sdk-generated-examples.test.ts.
 * Uses the manual registration pattern; /api/poll replaced with /api/tools/list_surfaces.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { sdkGeneratedExamplesSurface } from "../../src/surfaces/sdk_generated_examples_and_quickstarts.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  registerSurface(sdkGeneratedExamplesSurface);

  const app = new Hono();
  mountAll(honoAdapter(app), {
    backend: { handlers: {} },
    config: { serviceName: "Test Service", baseUrl: "http://test.local" },
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });
  return app;
}

describe("sdk_generated_examples_and_quickstarts", () => {
  describe("GET /api/examples", () => {
    it("returns 200 with list of available languages (curl, typescript, python, mcp-config)", async () => {
      const app = makeApp();
      const res = await app.request("/api/examples");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.available)).toBe(true);
      expect(body.available).toContain("curl");
      expect(body.available).toContain("typescript");
      expect(body.available).toContain("python");
      expect(body.available).toContain("mcp-config");
    });

    it("includes endpoint paths for each language", async () => {
      const app = makeApp();
      const res = await app.request("/api/examples");
      const body = await res.json();
      expect(Array.isArray(body.endpoints)).toBe(true);
      expect(body.endpoints.length).toBe(body.available.length);
    });
  });

  describe("GET /api/examples/:language", () => {
    it("returns curl example referencing registered tool endpoints", async () => {
      const app = makeApp();
      const res = await app.request("/api/examples/curl");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/x-shellscript");
      const text = await res.text();
      expect(text).toContain("curl");
      expect(text).toContain("/api/tools/list_surfaces");
    });

    it("returns typescript example with fetch calls to tool endpoints", async () => {
      const app = makeApp();
      const res = await app.request("/api/examples/typescript");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/typescript");
      const text = await res.text();
      expect(text).toContain("fetch");
      expect(text).toContain("/api/tools/list_surfaces");
    });

    it("returns python example with requests calls to tool endpoints", async () => {
      const app = makeApp();
      const res = await app.request("/api/examples/python");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/x-python");
      const text = await res.text();
      expect(text).toContain("requests");
      expect(text).toContain("/api/tools/list_surfaces");
    });

    it("returns mcp-config example as JSON with mcpServers", async () => {
      const app = makeApp();
      const res = await app.request("/api/examples/mcp-config");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("application/json");
      const text = await res.text();
      const body = JSON.parse(text);
      expect(body).toHaveProperty("mcpServers");
    });

    it("returns 404 for unknown language", async () => {
      const app = makeApp();
      const res = await app.request("/api/examples/ruby");
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("Unknown language");
      expect(Array.isArray(body.available)).toBe(true);
    });
  });
});
