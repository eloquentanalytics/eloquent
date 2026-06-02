import type { SurfaceRegistration } from "../types.js";

export const apiCatalogSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "api_catalog",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "RFC 9727 API catalog for automated API discovery via linkset format",
    user_story:
      "As an agent performing API discovery, I fetch /.well-known/api-catalog to find service-desc, service-doc, and status links in a machine-readable format, because RFC 9727 linksets are the standard way to advertise API metadata.",
    artifacts: ["GET /.well-known/api-catalog"],
    detection_rule: "GET request to /.well-known/api-catalog",
    standard_refs: ["RFC 9727", "RFC 9264"],
  },
  openapi: {
    "/.well-known/api-catalog": {
      get: {
        operationId: "getApiCatalog",
        summary: "API catalog (RFC 9727)",
        description: "RFC 9727 API catalog in linkset+json format.",
        tags: ["Discovery"],
        responses: {
          "200": { description: "API catalog linkset", content: { "application/linkset+json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  mount(router, { config }) {
    router.get("/.well-known/api-catalog", (ctx) => {
      const base = config.baseUrl.replace(/\/$/, "");
      const catalog = {
        linkset: [
          {
            anchor: `${base}/api`,
            links: [
              { rel: "service-doc", href: `${base}/llms.txt`, type: "text/plain" },
              { rel: "status", href: `${base}/api/surfaces`, type: "application/json" },
            ],
          },
          {
            anchor: `${base}/api/mcp`,
            links: [{ rel: "service-desc", href: `${base}/.well-known/mcp/server-card.json`, type: "application/json" }],
          },
        ],
      };
      ctx.setHeader("Content-Type", "application/linkset+json");
      ctx.setHeader("Cache-Control", "public, max-age=86400");
      return ctx.text(JSON.stringify(catalog));
    });
  },
};
