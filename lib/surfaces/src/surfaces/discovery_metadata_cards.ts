/**
 * discovery_metadata_cards
 *
 * Standards implemented:
 *   - OpenAI Plugin Manifest (schema_version "v1") — /.well-known/ai-plugin.json
 *     https://platform.openai.com/docs/plugins/introduction
 *
 * Artifacts:
 *   GET /.well-known/ai-plugin.json  — OpenAI-compatible plugin manifest
 *   GET /api/agent-card              — Unified agent card with all registered surfaces
 */

import { collectTools, listSurfaces } from "../registry.js";
import type { SurfaceRegistration } from "../types.js";

/** Slugify a service name for name_for_model (lowercase, spaces → underscores). */
function toModelName(serviceName: string): string {
  return serviceName.toLowerCase().replace(/\s+/g, "_");
}

export const discoveryMetadataCardsSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "discovery_metadata_cards",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description:
      "Multi-format agent cards at /.well-known/ai-plugin.json and /api/agent-card for agent discovery",
    user_story:
      "As a discovery agent, I pull the plugin manifest and unified agent card so I register this service in hosts that crawl .well-known or expect a single capability summary, because those entry points are optimized for automated onboarding.",
    artifacts: ["GET /.well-known/ai-plugin.json", "GET /api/agent-card"],
    detection_rule: "GET request to /.well-known/ai-plugin.json or /api/agent-card",
    standard_refs: ["OpenAI Plugin Manifest"],
  },
  openapi: {
    "/.well-known/ai-plugin.json": {
      get: {
        operationId: "getAIPluginManifest",
        summary: "AI plugin manifest",
        description:
          "OpenAI-compatible plugin manifest for agent discovery. Describes the service, authentication, and links to the OpenAPI spec.",
        tags: ["Agent Discovery"],
        responses: {
          "200": {
            description: "AI plugin manifest",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
    "/api/agent-card": {
      get: {
        operationId: "getAgentCard",
        summary: "Unified agent card",
        description:
          "Comprehensive agent card listing all capabilities, authentication methods, interfaces (REST, MCP, A2A), and the full interaction-surfaces catalog.",
        tags: ["Agent Discovery"],
        responses: {
          "200": {
            description: "Agent card",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
  mount(router, { config }) {
    const base = config.baseUrl.replace(/\/$/, "");

    // OpenAI-style plugin manifest
    router.get("/.well-known/ai-plugin.json", (ctx) => {
      ctx.setHeader("Cache-Control", "public, max-age=86400");
      return ctx.json({
        schema_version: "v1",
        name_for_human: config.serviceName,
        name_for_model: toModelName(config.serviceName),
        description_for_human: `${config.serviceName} — agent-accessible service.`,
        description_for_model: `Use ${config.serviceName} to invoke its registered tools and capabilities. Refer to the OpenAPI spec and agent card for available operations.`,
        auth: {
          type: config.authServer ? "service_http" : "none",
          ...(config.authServer ? { authorization_type: "bearer" } : {}),
        },
        api: {
          type: "openapi",
          url: `${base}/api/openapi.json`,
        },
        logo_url: `${base}/static/logo.png`,
        contact_email: config.contact ?? "",
        legal_info_url: `${base}/terms`,
      });
    });

    // Unified agent card with all surfaces
    router.get("/api/agent-card", (ctx) => {
      const surfaces = listSurfaces();
      const tools = collectTools();
      const toolNames = tools.map((t) => t.name);

      return ctx.json({
        name: config.serviceName,
        version: "1.0.0",
        description: `${config.serviceName} exposes agent-facing surfaces for discovery, tool invocation, and integration.`,
        base_url: base,
        capabilities: {
          streaming: false,
          async_execution: false,
          feedback: false,
          dry_run: false,
        },
        authentication: {
          methods: config.authServer ? ["bearer_api_key"] : ["none"],
          ...(config.authServer ? { auth_server: config.authServer } : {}),
        },
        interfaces: {
          rest: { endpoint: "/api", spec: "/api/openapi.json", docs: "/llms.txt" },
          mcp: { endpoint: "/api/mcp", tools: toolNames },
          a2a: { agent_card: "/.well-known/agent.json", task_endpoint: "/api/a2a/tasks/send" },
          llms_txt: { compact: "/llms.txt", full: "/llms-full.txt" },
        },
        surfaces: surfaces.map((s) => ({
          pattern_id: s.pattern_id,
          category: s.category,
          user_types: s.user_types,
          description: s.description,
          user_story: s.user_story,
        })),
      });
    });
  },
};
