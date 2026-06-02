import type { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { config } from "../config.js";

registerSurface({
  metadata: {
    pattern_id: "sitemap_xml_surface",
    category: "standard",
    user_types: ["coding_agent", "browser_agent"],
    description: "XML sitemap with canonical URLs for search engines and discovery agents",
    user_story:
      "As a web crawler or search indexer, I fetch /sitemap.xml to discover all public pages and API endpoints efficiently, because sitemaps are the standard way to enumerate a site's URL structure.",
    artifacts: ["GET /sitemap.xml"],
    detection_rule: "GET request to /sitemap.xml",
    standard_refs: ["Sitemaps.org Protocol"],
  },
  openapi: {
    "/sitemap.xml": {
      get: {
        operationId: "getSitemap",
        summary: "XML sitemap",
        description: "Standard sitemap.xml listing all public pages and key API endpoints with last modification dates and change frequencies.",
        tags: ["Discovery"],
        responses: {
          "200": {
            description: "XML sitemap",
            content: { "application/xml": { schema: { type: "string" } } },
          },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/sitemap.xml", (c) => {
      const baseUrl = config.APP_BASE_URL;
      const now = new Date().toISOString().split("T")[0];

      const urls = [
        // Public pages
        { loc: baseUrl, priority: "1.0", changefreq: "daily" },
        { loc: `${baseUrl}/pricing`, priority: "0.9", changefreq: "weekly" },
        { loc: `${baseUrl}/surfaces`, priority: "0.8", changefreq: "weekly" },

        // API discovery endpoints
        { loc: `${baseUrl}/api/docs`, priority: "0.9", changefreq: "weekly" },
        { loc: `${baseUrl}/api/openapi.json`, priority: "0.9", changefreq: "weekly" },
        { loc: `${baseUrl}/llms.txt`, priority: "1.0", changefreq: "daily" },
        { loc: `${baseUrl}/llms-full.txt`, priority: "0.9", changefreq: "daily" },

        // Agent discovery endpoints
        { loc: `${baseUrl}/.well-known/ai-plugin.json`, priority: "0.9", changefreq: "weekly" },
        { loc: `${baseUrl}/.well-known/agent.json`, priority: "0.9", changefreq: "weekly" },
        { loc: `${baseUrl}/.well-known/api-catalog`, priority: "0.9", changefreq: "weekly" },
        { loc: `${baseUrl}/.well-known/mcp/server-card.json`, priority: "0.8", changefreq: "weekly" },
        { loc: `${baseUrl}/.well-known/agent-skills/index.json`, priority: "0.8", changefreq: "weekly" },
        { loc: `${baseUrl}/api/agent-card`, priority: "0.9", changefreq: "weekly" },
        { loc: `${baseUrl}/api/surfaces`, priority: "0.8", changefreq: "weekly" },
        { loc: `${baseUrl}/api/routing-descriptions.json`, priority: "0.7", changefreq: "weekly" },
      ];

      const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url>
    <loc>${u.loc}</loc>
    <lastmod>${now}</lastmod>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`).join("\n")}
</urlset>`;

      return new Response(sitemap, {
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
        },
      });
    });
  },
});
