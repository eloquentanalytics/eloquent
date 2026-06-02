import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("robots_txt_surface", () => {
  describe("GET /robots.txt", () => {
    it("returns 200 with robots.txt content", async () => {
      const res = await app.request("/robots.txt");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/plain");
      const body = await res.text();
      expect(body).toContain("User-agent:");
      expect(body).toContain("robots.txt for Eloquent Poll");
    });

    it("includes AI bot directives", async () => {
      const res = await app.request("/robots.txt");
      const body = await res.text();
      expect(body).toContain("User-agent: GPTBot");
      expect(body).toContain("User-agent: Claude-Web");
      expect(body).toContain("User-agent: Google-Extended");
      expect(body).toContain("User-agent: OAI-SearchBot");
      expect(body).toContain("User-agent: CCBot");
    });

    it("includes Content-Signal directives", async () => {
      const res = await app.request("/robots.txt");
      const body = await res.text();
      expect(body).toContain("Content-Signal:");
      expect(body).toContain("ai-train=yes");
      expect(body).toContain("search=yes");
      expect(body).toContain("ai-input=yes");
    });

    it("includes sitemap reference", async () => {
      const res = await app.request("/robots.txt");
      const body = await res.text();
      expect(body).toContain("Sitemap:");
      expect(body).toContain("/sitemap.xml");
    });

    it("has correct cache headers", async () => {
      const res = await app.request("/robots.txt");
      expect(res.headers.get("Cache-Control")).toContain("public");
      expect(res.headers.get("Cache-Control")).toContain("max-age=86400");
    });
  });
});
