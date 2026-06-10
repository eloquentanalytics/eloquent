/**
 * @surface discovery_metadata_cards
 * @category emerging
 * @artifacts GET /.well-known/ai-plugin.json, GET /api/agent-card
 * @standard_refs OpenAI Plugin Manifest
 */

import { describe, it, expect } from "vitest";
import { createSurfacesApp } from "../../src/app.js";

function makeApp() {
  return createSurfacesApp({ serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" });
}

describe("discovery_metadata_cards", () => {
  describe("GET /.well-known/ai-plugin.json", () => {
    it("returns 200 with OpenAI plugin manifest", async () => {
      const app = makeApp();
      const res = await app.request("/.well-known/ai-plugin.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.schema_version).toBe("v1");
      expect(body.name_for_human).toBe("Test Service");
      expect(body.name_for_model).toBe("test_service");
    });

    it("includes auth and api configuration", async () => {
      const app = makeApp();
      const res = await app.request("/.well-known/ai-plugin.json");
      const body = await res.json();
      expect(body.auth.type).toBeTruthy();
      expect(body.api.type).toBe("openapi");
      expect(body.api.url).toContain("/api/openapi.json");
    });

    it("includes contact and legal info", async () => {
      const app = makeApp();
      const res = await app.request("/.well-known/ai-plugin.json");
      const body = await res.json();
      expect(body.contact_email).toBeTruthy();
      expect(body.legal_info_url).toBeTruthy();
    });
  });

  describe("GET /api/agent-card", () => {
    it("returns 200 with unified agent card", async () => {
      const app = makeApp();
      const res = await app.request("/api/agent-card");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.name).toBe("Test Service");
      expect(body.version).toBe("1.0.0");
    });

    it("includes capabilities", async () => {
      const app = makeApp();
      const res = await app.request("/api/agent-card");
      const body = await res.json();
      expect(body.capabilities).toBeDefined();
      expect(typeof body.capabilities.streaming).toBe("boolean");
      expect(typeof body.capabilities.async_execution).toBe("boolean");
    });

    it("includes interfaces", async () => {
      const app = makeApp();
      const res = await app.request("/api/agent-card");
      const body = await res.json();
      expect(body.interfaces.rest).toHaveProperty("endpoint");
      expect(body.interfaces.mcp).toHaveProperty("endpoint");
      expect(body.interfaces.a2a).toHaveProperty("agent_card");
    });

    it("includes registered surfaces", async () => {
      const app = makeApp();
      const res = await app.request("/api/agent-card");
      const body = await res.json();
      expect(Array.isArray(body.surfaces)).toBe(true);
      expect(body.surfaces.length).toBeGreaterThanOrEqual(11);
      for (const surface of body.surfaces) {
        expect(surface).toHaveProperty("pattern_id");
        expect(surface).toHaveProperty("category");
        expect(surface).toHaveProperty("user_types");
        expect(Array.isArray((surface as { user_types: unknown }).user_types)).toBe(true);
        expect(surface).toHaveProperty("user_story");
      }
    });

    it("includes mcp tools listing list_surfaces and get_surface", async () => {
      const app = makeApp();
      const res = await app.request("/api/agent-card");
      const body = await res.json();
      expect(Array.isArray(body.interfaces.mcp.tools)).toBe(true);
      expect(body.interfaces.mcp.tools).toContain("list_surfaces");
      expect(body.interfaces.mcp.tools).toContain("get_surface");
    });
  });
});
