import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("sitemap_xml_surface", () => {
  describe("GET /sitemap.xml", () => {
    it("returns 200 with XML sitemap", async () => {
      const res = await app.request("/sitemap.xml");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("application/xml");
      const body = await res.text();
      expect(body).toContain('<?xml version="1.0"');
      expect(body).toContain("<urlset");
      expect(body).toContain("http://www.sitemaps.org/schemas/sitemap/0.9");
    });

    it("includes public pages", async () => {
      const res = await app.request("/sitemap.xml");
      const body = await res.text();
      expect(body).toContain("<loc>");
      expect(body).toContain("/pricing");
      expect(body).toContain("/surfaces");
    });

    it("includes API discovery endpoints", async () => {
      const res = await app.request("/sitemap.xml");
      const body = await res.text();
      expect(body).toContain("/api/openapi.json");
      expect(body).toContain("/llms.txt");
      expect(body).toContain("/.well-known/ai-plugin.json");
      expect(body).toContain("/.well-known/agent.json");
      expect(body).toContain("/.well-known/api-catalog");
    });

    it("includes proper XML elements", async () => {
      const res = await app.request("/sitemap.xml");
      const body = await res.text();
      expect(body).toContain("<lastmod>");
      expect(body).toContain("<changefreq>");
      expect(body).toContain("<priority>");
    });

    it("has correct cache headers", async () => {
      const res = await app.request("/sitemap.xml");
      expect(res.headers.get("Cache-Control")).toContain("public");
      expect(res.headers.get("Cache-Control")).toContain("max-age=86400");
    });
  });
});
