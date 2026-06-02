import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("mcp_server_card_surface", () => {
  describe("GET /.well-known/mcp/server-card.json", () => {
    it("returns 200 with MCP server card", async () => {
      const res = await app.request("/.well-known/mcp/server-card.json");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("serverInfo");
      expect(body.serverInfo.name).toBe("eloquent-poll");
      expect(body.serverInfo.version).toBe("1.0.0");
    });

    it("includes transport configuration", async () => {
      const res = await app.request("/.well-known/mcp/server-card.json");
      const body = await res.json();
      expect(body.transport).toBeDefined();
      expect(body.transport.type).toBe("http");
      expect(body.transport.method).toBe("POST");
      expect(body.transport.endpoint).toContain("/api/mcp");
    });

    it("declares capabilities", async () => {
      const res = await app.request("/.well-known/mcp/server-card.json");
      const body = await res.json();
      expect(body.capabilities).toBeDefined();
      expect(body.capabilities.tools.available).toBe(true);
    });

    it("lists available tools", async () => {
      const res = await app.request("/.well-known/mcp/server-card.json");
      const body = await res.json();
      expect(Array.isArray(body.tools)).toBe(true);
      const toolNames = body.tools.map((t: { name: string }) => t.name);
      expect(toolNames).toContain("poll_question");
      expect(toolNames).toContain("get_poll_result");
      expect(toolNames).toContain("get_balance");
    });

    it("includes authentication info", async () => {
      const res = await app.request("/.well-known/mcp/server-card.json");
      const body = await res.json();
      expect(body.authentication).toBeDefined();
      expect(body.authentication.type).toBe("bearer");
    });
  });
});
