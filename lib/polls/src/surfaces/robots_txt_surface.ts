import type { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { config } from "../config.js";

registerSurface({
  metadata: {
    pattern_id: "robots_txt_surface",
    category: "standard",
    user_types: ["coding_agent", "browser_agent"],
    description: "robots.txt with AI bot directives and Content Signals for crawl control",
    user_story:
      "As a discovery crawler or AI training agent, I fetch /robots.txt to learn which paths I may access and whether content can be used for training, search indexing, or agent input, because this is the universal entry point for automated access policies.",
    artifacts: ["GET /robots.txt"],
    detection_rule: "GET request to /robots.txt",
    standard_refs: ["RFC 9309", "Content Signals v1"],
  },
  openapi: {
    "/robots.txt": {
      get: {
        operationId: "getRobotsTxt",
        summary: "Robots.txt with AI bot rules",
        description: "Standard robots.txt file with User-agent directives for AI crawlers (GPTBot, Claude-Web, Google-Extended) and Content-Signal directives declaring usage permissions for training, search, and agent input.",
        tags: ["Discovery"],
        responses: {
          "200": {
            description: "Robots.txt file",
            content: { "text/plain": { schema: { type: "string" } } },
          },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/robots.txt", (c) => {
      const robotsTxt = `# robots.txt for Eloquent Poll
# RFC 9309: Robots Exclusion Protocol
# Content Signals: https://contentsignals.org/

# Content usage signals per Content Signals v1
# ai-train: may content be used to train AI models
# search: may content be indexed for search
# ai-input: may content be used as agent context/input
Content-Signal: ai-train=yes, search=yes, ai-input=yes

# All agents: allow access to public endpoints
User-agent: *
Allow: /
Allow: /api/
Allow: /.well-known/
Allow: /llms.txt
Allow: /llms-full.txt
Disallow: /api/internal/
Disallow: /dashboard

# AI-specific bot agents
User-agent: GPTBot
Allow: /

User-agent: OAI-SearchBot
Allow: /

User-agent: Claude-Web
Allow: /

User-agent: Google-Extended
Allow: /

User-agent: CCBot
Allow: /

User-agent: anthropic-ai
Allow: /

User-agent: Applebot-Extended
Allow: /

User-agent: cohere-ai
Allow: /

# Sitemap reference
Sitemap: ${config.APP_BASE_URL}/sitemap.xml
`;

      c.header("Content-Type", "text/plain; charset=utf-8");
      c.header("Cache-Control", "public, max-age=86400");
      return c.text(robotsTxt);
    });
  },
});
