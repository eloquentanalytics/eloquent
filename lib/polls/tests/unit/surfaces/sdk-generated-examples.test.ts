import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("sdk_generated_examples_and_quickstarts", () => {
  describe("GET /api/examples", () => {
    it("returns 200 with list of available languages", async () => {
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
      const res = await app.request("/api/examples");
      const body = await res.json();
      expect(Array.isArray(body.endpoints)).toBe(true);
      expect(body.endpoints.length).toBe(body.available.length);
    });
  });

  describe("GET /api/examples/:language", () => {
    it("returns curl example as shell script", async () => {
      const res = await app.request("/api/examples/curl");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/x-shellscript");
      const text = await res.text();
      expect(text).toContain("curl");
      expect(text).toContain("/api/poll");
    });

    it("returns typescript example", async () => {
      const res = await app.request("/api/examples/typescript");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/typescript");
      const text = await res.text();
      expect(text).toContain("fetch");
    });

    it("returns python example", async () => {
      const res = await app.request("/api/examples/python");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/x-python");
      const text = await res.text();
      expect(text).toContain("requests");
    });

    it("returns mcp-config example as JSON", async () => {
      const res = await app.request("/api/examples/mcp-config");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("application/json");
      const text = await res.text();
      const body = JSON.parse(text);
      expect(body).toHaveProperty("mcpServers");
    });

    it("returns 404 for unknown language", async () => {
      const res = await app.request("/api/examples/ruby");
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("Unknown language");
      expect(Array.isArray(body.available)).toBe(true);
    });
  });
});
