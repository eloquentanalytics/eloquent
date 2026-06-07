/**
 * markdown_negotiation_surface — content negotiation for Accept: text/markdown.
 *
 * Pass-through middleware: intercepts requests with Accept: text/markdown on
 * non-API, non-.well-known routes and returns a clean markdown representation
 * of the page instead of HTML. Designed for LLM agents that prefer markdown as
 * their native consumption format over HTML.
 *
 * Reference: eloquentpoll src/surfaces/markdown_negotiation_surface.ts
 * Ported to eloquentsurfaces patterns: framework-neutral SurfaceRegistration,
 * config.serviceName / config.baseUrl replacing hardcoded "Eloquent Poll" values,
 * and surface content adapted from poll-specific pages to generic service pages.
 *
 * standard_refs: Cloudflare Markdown for Agents
 */

import type { SurfaceRegistration } from "../types.js";

export const markdownNegotiationSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "markdown_negotiation_surface",
    category: "speculative",
    user_types: ["coding_agent"],
    description:
      "Content negotiation for Accept: text/markdown returning markdown versions of HTML pages",
    user_story:
      "As an agent fetching pages with Accept: text/markdown, I receive clean markdown instead of HTML so I can parse content more easily without DOM processing, because markdown is the native format for LLM consumption.",
    artifacts: ["Markdown response for Accept: text/markdown"],
    detection_rule: "Request with Accept: text/markdown header receives text/markdown response",
    standard_refs: ["Cloudflare Markdown for Agents"],
  },
  mount(router, { config }) {
    const base = config.baseUrl.replace(/\/$/, "");

    router.use("*", async (ctx, next) => {
      const accept = ctx.header("Accept") || "";
      const path = ctx.path;

      // Only process for HTML pages, not API endpoints or .well-known routes.
      if (
        !accept.includes("text/markdown") ||
        path.startsWith("/api/") ||
        path.startsWith("/.well-known/")
      ) {
        return next();
      }

      // Generate markdown content based on route.
      let markdown = "";

      if (path === "/") {
        markdown = `# ${config.serviceName}

${config.serviceName} is powered by **eloquentsurfaces** — a framework for building services that are discoverable and invocable by both humans and AI agents.

## Discovery Endpoints

- [robots.txt](${base}/robots.txt) — Robots exclusion protocol
- [sitemap.xml](${base}/sitemap.xml) — XML sitemap
- [A2A Agent Card](${base}/.well-known/agent.json) — Google A2A agent card
- [MCP Server Card](${base}/.well-known/mcp/server-card.json) — MCP server card
- [OAuth Discovery](${base}/.well-known/oauth-authorization-server) — OAuth authorization server metadata
- [Surface Catalog](${base}/api/surfaces) — Machine-readable surface catalog (JSON)
- [OpenAPI Spec](${base}/api/openapi) — OpenAPI specification
- [LLM Documentation](${base}/llms.txt) — LLM-readable service description

## Interaction

\`\`\`
GET ${base}/llms.txt
Accept: text/plain
\`\`\`

\`\`\`
GET ${base}/.well-known/agent.json
Accept: application/json
\`\`\`

[Switch to human view](${base}/?view=human)
`;
      } else {
        // For unknown routes, pass through to the normal handler.
        return next();
      }

      ctx.setHeader("Content-Type", "text/markdown; charset=utf-8");
      ctx.setHeader("Cache-Control", "public, max-age=3600");
      ctx.setResponse(new Response(markdown, {
        status: 200,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      }));
    });
  },
};
