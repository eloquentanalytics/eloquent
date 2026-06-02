import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("api_catalog_surface", () => {
  describe("GET /.well-known/api-catalog", () => {
    it("returns 200 with linkset format", async () => {
      const res = await app.request("/.well-known/api-catalog");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("application/linkset+json");
      const body = await res.json();
      expect(body).toHaveProperty("linkset");
      expect(Array.isArray(body.linkset)).toBe(true);
    });

    it("includes API endpoint with service-desc link", async () => {
      const res = await app.request("/.well-known/api-catalog");
      const body = await res.json();
      const apiEntry = body.linkset.find((entry: { anchor: string }) => entry.anchor.includes("/api"));
      expect(apiEntry).toBeDefined();
      expect(apiEntry.links).toBeDefined();
      const serviceDesc = apiEntry.links.find((link: { rel: string }) => link.rel === "service-desc");
      expect(serviceDesc).toBeDefined();
      expect(serviceDesc.href).toContain("/api/openapi.json");
    });

    it("includes service-doc and status links", async () => {
      const res = await app.request("/.well-known/api-catalog");
      const body = await res.json();
      const apiEntry = body.linkset.find((entry: { anchor: string }) => entry.anchor.includes("/api"));
      const serviceDoc = apiEntry.links.find((link: { rel: string }) => link.rel === "service-doc");
      const status = apiEntry.links.find((link: { rel: string }) => link.rel === "status");
      expect(serviceDoc).toBeDefined();
      expect(serviceDoc.href).toContain("/api/docs");
      expect(status).toBeDefined();
      expect(status.href).toContain("/api/health");
    });

    it("has correct cache headers", async () => {
      const res = await app.request("/.well-known/api-catalog");
      expect(res.headers.get("Cache-Control")).toContain("public");
      expect(res.headers.get("Cache-Control")).toContain("max-age=86400");
    });
  });
});
