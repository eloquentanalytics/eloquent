import type { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { config } from "../config.js";

registerSurface({
  metadata: {
    pattern_id: "api_catalog_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "RFC 9727 API catalog for automated API discovery via linkset format",
    user_story:
      "As an agent performing API discovery, I fetch /.well-known/api-catalog to find service-desc (OpenAPI), service-doc (docs), and status (health) links in a machine-readable format, because RFC 9727 linksets are the standard way to advertise API metadata.",
    artifacts: ["GET /.well-known/api-catalog"],
    detection_rule: "GET request to /.well-known/api-catalog with Accept: application/linkset+json",
    standard_refs: ["RFC 9727", "RFC 9264"],
  },
  openapi: {
    "/.well-known/api-catalog": {
      get: {
        operationId: "getApiCatalog",
        summary: "API catalog (RFC 9727)",
        description: "RFC 9727 API catalog in linkset+json format. Provides links to OpenAPI spec (service-desc), documentation (service-doc), and health endpoint (status) for automated API discovery.",
        tags: ["Discovery"],
        responses: {
          "200": {
            description: "API catalog linkset",
            content: {
              "application/linkset+json": { schema: { type: "object" } },
            },
          },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/.well-known/api-catalog", (c) => {
      const baseUrl = config.APP_BASE_URL;

      const catalog = {
        linkset: [
          {
            anchor: `${baseUrl}/api`,
            links: [
              {
                rel: "service-desc",
                href: `${baseUrl}/api/openapi.json`,
                type: "application/json",
              },
              {
                rel: "service-doc",
                href: `${baseUrl}/api/docs`,
                type: "text/html",
              },
              {
                rel: "status",
                href: `${baseUrl}/api/health`,
                type: "application/json",
              },
            ],
          },
          {
            anchor: `${baseUrl}/api/mcp`,
            links: [
              {
                rel: "service-desc",
                href: `${baseUrl}/.well-known/mcp/server-card.json`,
                type: "application/json",
              },
              {
                rel: "service-doc",
                href: `${baseUrl}/llms-full.txt`,
                type: "text/plain",
              },
            ],
          },
        ],
      };

      return new Response(JSON.stringify(catalog), {
        headers: {
          "Content-Type": "application/linkset+json",
          "Cache-Control": "public, max-age=86400",
        },
      });
    });
  },
});
