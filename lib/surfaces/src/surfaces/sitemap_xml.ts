import type { SurfaceRegistration } from "../types.js";

export const sitemapXmlSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "sitemap_xml",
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
        description: "Standard sitemap.xml listing public pages and discovery endpoints.",
        tags: ["Discovery"],
        responses: {
          "200": { description: "XML sitemap", content: { "application/xml": { schema: { type: "string" } } } },
        },
      },
    },
  },
  mount(router, { config }) {
    router.get("/sitemap.xml", (ctx) => {
      const base = config.baseUrl.replace(/\/$/, "");
      const now = new Date().toISOString().split("T")[0];
      const locs = [
        base,
        `${base}/llms.txt`,
        `${base}/.well-known/api-catalog`,
        `${base}/.well-known/agent.json`,
        `${base}/.well-known/mcp/server-card.json`,
        `${base}/.well-known/oauth-protected-resource`,
        `${base}/api/surfaces`,
      ];
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${locs
  .map((loc) => `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${now}</lastmod>\n  </url>`)
  .join("\n")}
</urlset>`;
      ctx.setHeader("Content-Type", "application/xml; charset=utf-8");
      ctx.setHeader("Cache-Control", "public, max-age=86400");
      return ctx.text(xml);
    });
  },
};
