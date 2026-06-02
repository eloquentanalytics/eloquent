import type { SurfaceRegistration } from "../types.js";

export const robotsTxtSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "robots_txt",
    category: "standard",
    user_types: ["coding_agent", "browser_agent"],
    description: "robots.txt with AI bot directives and Content Signals for crawl control",
    user_story:
      "As a discovery crawler or AI training agent, I fetch /robots.txt to learn which paths I may access and whether content can be used for training, search, or agent input, because this is the universal entry point for automated access policies.",
    artifacts: ["GET /robots.txt"],
    detection_rule: "GET request to /robots.txt",
    standard_refs: ["RFC 9309", "Content Signals v1"],
  },
  openapi: {
    "/robots.txt": {
      get: {
        operationId: "getRobotsTxt",
        summary: "Robots.txt with AI bot rules",
        description: "robots.txt with User-agent directives for AI crawlers and Content-Signal usage permissions.",
        tags: ["Discovery"],
        responses: {
          "200": { description: "Robots.txt file", content: { "text/plain": { schema: { type: "string" } } } },
        },
      },
    },
  },
  mount(router, { config }) {
    router.get("/robots.txt", (ctx) => {
      const body = `# robots.txt for ${config.serviceName}
# RFC 9309: Robots Exclusion Protocol
# Content Signals: https://contentsignals.org/

Content-Signal: ai-train=yes, search=yes, ai-input=yes

User-agent: *
Allow: /
Allow: /api/
Allow: /.well-known/
Allow: /llms.txt

Sitemap: ${config.baseUrl}/sitemap.xml
`;
      ctx.setHeader("Content-Type", "text/plain; charset=utf-8");
      ctx.setHeader("Cache-Control", "public, max-age=86400");
      return ctx.text(body);
    });
  },
};
