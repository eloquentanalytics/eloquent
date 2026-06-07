/**
 * Reference: eloquentpoll src/surfaces/schema_first_routing_descriptions.ts
 * Ported to eloquentsurfaces patterns: framework-neutral SurfaceRegistration,
 * config.serviceName / config.baseUrl replacing hardcoded values, and routes
 * derived generically from collectOpenApiPaths() rather than poll-specific paths.
 */

import { collectOpenApiPaths } from "../registry.js";
import type { SurfaceRegistration } from "../types.js";

export const schemaFirstRoutingDescriptionsSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "schema_first_routing_descriptions",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "Enhanced OpenAPI with x-agent-hints and machine-readable routing descriptions",
    user_story:
      "As a planner agent, I read routing-descriptions.json for per-route cost and latency hints so I pick the right endpoint before spending credits, because I need machine-readable guidance denser than prose docs.",
    artifacts: ["GET /api/routing-descriptions.json"],
    detection_rule: "GET request to /api/routing-descriptions.json",
    standard_refs: ["OpenAPI 3.x", "x-agent-hints"],
  },
  openapi: {
    "/api/routing-descriptions.json": {
      get: {
        operationId: "getRoutingDescriptions",
        summary: "Machine-readable routing descriptions",
        description:
          "Returns enhanced route metadata with x-agent-hints including cost estimates, latency estimates, and usage guidance for each endpoint.",
        tags: ["Agent Discovery"],
        responses: {
          "200": {
            description: "Routing descriptions with agent hints",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
  mount(router, { config }) {
    router.get("/api/routing-descriptions.json", (ctx) => {
      const base = config.baseUrl.replace(/\/$/, "");

      // Derive routes generically from every registered surface's OpenAPI paths.
      const openApiPaths = collectOpenApiPaths();
      const routes = Object.entries(openApiPaths).flatMap(([path, pathItem]) => {
        const methods = ["get", "post", "put", "patch", "delete", "options"] as const;
        return methods
          .filter((m) => m in (pathItem as Record<string, unknown>))
          .map((method) => {
            const operation = (pathItem as Record<string, Record<string, unknown>>)[method] ?? {};
            const operationId =
              typeof operation.operationId === "string" ? operation.operationId : undefined;
            const summary =
              typeof operation.summary === "string" ? operation.summary : undefined;
            const tags = Array.isArray(operation.tags) ? (operation.tags as string[]) : [];
            const isReadOnly = method === "get" || method === "options";
            const isDiscovery =
              tags.includes("Discovery") || tags.includes("Agent Discovery");

            return {
              path,
              method: method.toUpperCase(),
              ...(operationId ? { operation_id: operationId } : {}),
              ...(summary ? { summary } : {}),
              "x-agent-hints": {
                when_to_use: summary ?? `Invoke ${method.toUpperCase()} ${path}`,
                cost_estimate: isDiscovery ? "free" : isReadOnly ? "free" : "varies",
                latency_estimate: isDiscovery ? "<100ms" : isReadOnly ? "<200ms" : "<500ms",
                requires_auth: false,
                idempotent: isReadOnly,
              },
            };
          });
      });

      return ctx.json({
        service: config.serviceName,
        version: "1.0.0",
        base_url: base,
        routes,
      });
    });
  },
};
