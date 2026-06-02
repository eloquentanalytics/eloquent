import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("discovery_metadata_cards", () => {
  describe("GET /.well-known/ai-plugin.json", () => {
    it("returns 200 with OpenAI plugin manifest", async () => {
      const res = await app.request("/.well-known/ai-plugin.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.schema_version).toBe("v1");
      expect(body.name_for_human).toBe("Eloquent Poll");
      expect(body.name_for_model).toBe("eloquent_poll");
    });

    it("includes auth and api configuration", async () => {
      const res = await app.request("/.well-known/ai-plugin.json");
      const body = await res.json();
      expect(body.auth.type).toBe("service_http");
      expect(body.api.type).toBe("openapi");
      expect(body.api.url).toContain("/api/openapi.json");
    });

    it("includes contact and legal info", async () => {
      const res = await app.request("/.well-known/ai-plugin.json");
      const body = await res.json();
      expect(body.contact_email).toBeTruthy();
      expect(body.legal_info_url).toBeTruthy();
    });
  });

  describe("GET /api/agent-card", () => {
    it("returns 200 with unified agent card", async () => {
      const res = await app.request("/api/agent-card");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.name).toBe("Eloquent Poll");
      expect(body.version).toBe("1.0.0");
    });

    it("includes capabilities", async () => {
      const res = await app.request("/api/agent-card");
      const body = await res.json();
      expect(body.capabilities.polling).toBe(true);
      expect(body.capabilities.streaming).toBe(true);
      expect(body.capabilities.async_execution).toBe(true);
    });

    it("includes interfaces", async () => {
      const res = await app.request("/api/agent-card");
      const body = await res.json();
      expect(body.interfaces.rest).toHaveProperty("endpoint");
      expect(body.interfaces.mcp).toHaveProperty("endpoint");
      expect(body.interfaces.a2a).toHaveProperty("agent_card");
    });

    it("includes registered surfaces", async () => {
      const res = await app.request("/api/agent-card");
      const body = await res.json();
      expect(Array.isArray(body.surfaces)).toBe(true);
      expect(body.surfaces.length).toBeGreaterThanOrEqual(23);
      for (const surface of body.surfaces) {
        expect(surface).toHaveProperty("pattern_id");
        expect(surface).toHaveProperty("category");
        expect(surface).toHaveProperty("user_types");
        expect(Array.isArray((surface as { user_types: unknown }).user_types)).toBe(true);
        expect(surface).toHaveProperty("user_story");
      }
    });
  });
});
