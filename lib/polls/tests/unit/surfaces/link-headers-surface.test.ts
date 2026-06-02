import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("link_headers_surface", () => {
  describe("GET /", () => {
    it("returns Link headers on homepage", async () => {
      const res = await app.request("/");
      const linkHeader = res.headers.get("Link");
      expect(linkHeader).toBeDefined();
      expect(linkHeader).toContain("/.well-known/api-catalog");
    });

    it("includes api-catalog link relation", async () => {
      const res = await app.request("/");
      const linkHeader = res.headers.get("Link");
      expect(linkHeader).toContain('rel="api-catalog"');
    });

    it("includes service-desc and service-doc links", async () => {
      const res = await app.request("/");
      const linkHeader = res.headers.get("Link");
      expect(linkHeader).toContain('/api/openapi.json');
      expect(linkHeader).toContain('rel="service-desc"');
      expect(linkHeader).toContain('/api/docs');
      expect(linkHeader).toContain('rel="service-doc"');
    });

    it("includes status (health) link", async () => {
      const res = await app.request("/");
      const linkHeader = res.headers.get("Link");
      expect(linkHeader).toContain('/api/health');
      expect(linkHeader).toContain('rel="status"');
    });

    it("includes alternate link to llms.txt", async () => {
      const res = await app.request("/");
      const linkHeader = res.headers.get("Link");
      expect(linkHeader).toContain('/llms.txt');
      expect(linkHeader).toContain('rel="alternate"');
    });

    it("includes agent discovery links", async () => {
      const res = await app.request("/");
      const linkHeader = res.headers.get("Link");
      expect(linkHeader).toContain('/.well-known/ai-plugin.json');
      expect(linkHeader).toContain('/.well-known/agent.json');
    });

    it("includes sitemap link", async () => {
      const res = await app.request("/");
      const linkHeader = res.headers.get("Link");
      expect(linkHeader).toContain('/sitemap.xml');
      expect(linkHeader).toContain('rel="sitemap"');
    });

    it("does not add Link headers to other routes", async () => {
      const res = await app.request("/api/health");
      const linkHeader = res.headers.get("Link");
      // Link headers should only be on homepage
      // Health endpoint might have other headers, but not the discovery Link headers
      if (linkHeader) {
        expect(linkHeader).not.toContain('rel="api-catalog"');
      }
    });
  });
});
