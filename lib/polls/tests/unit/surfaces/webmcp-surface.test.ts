import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("webmcp_surface", () => {
  describe("GET /webmcp.js", () => {
    it("returns WebMCP initialization script", async () => {
      const res = await app.request("/webmcp.js");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("application/javascript");
      const body = await res.text();
      expect(body).toContain("navigator.modelContext");
      expect(body).toContain("provideContext");
      expect(body).toContain("[WebMCP]");
    });

    it("includes poll_question tool definition", async () => {
      const res = await app.request("/webmcp.js");
      const body = await res.text();
      expect(body).toContain("poll_question");
      expect(body).toContain("Submit a poll question with discrete options");
      expect(body).toContain("inputSchema");
    });

    it("includes get_balance tool definition", async () => {
      const res = await app.request("/webmcp.js");
      const body = await res.text();
      expect(body).toContain("get_balance");
      expect(body).toContain("Check your remaining account balance");
    });

    it("includes source information", async () => {
      const res = await app.request("/webmcp.js");
      const body = await res.text();
      expect(body).toContain("Eloquent Poll");
      expect(body).toContain("Multi-model consensus polling service");
    });

    it("gracefully handles missing WebMCP API", async () => {
      const res = await app.request("/webmcp.js");
      const body = await res.text();
      expect(body).toContain("navigator.modelContext not available");
      expect(body).toContain("browser may not support WebMCP");
    });

    it("has correct cache headers", async () => {
      const res = await app.request("/webmcp.js");
      expect(res.headers.get("Cache-Control")).toContain("public");
      expect(res.headers.get("Cache-Control")).toContain("max-age=3600");
    });
  });
});
