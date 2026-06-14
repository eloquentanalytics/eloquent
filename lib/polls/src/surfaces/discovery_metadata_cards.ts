import { documentSurfaceRegistration } from "./_document_surface.js";
import { listSurfaces } from "./registry.js";

export const discoveryMetadataCardsSurface = documentSurfaceRegistration({
  metadata: {
    pattern_id: "discovery_metadata_cards",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description: "Multi-format agent cards at /.well-known/ai-plugin.json and /api/agent-card for agent discovery",
    user_story:
      "As a discovery agent, I pull the plugin manifest and unified agent card so I register this service in hosts that crawl .well-known or expect a single capability summary, because those entry points are optimized for automated onboarding.",
    artifacts: ["GET /.well-known/ai-plugin.json", "GET /api/agent-card"],
    detection_rule: "GET request to /.well-known/ai-plugin.json or /api/agent-card",
    standard_refs: ["OpenAI Plugin Manifest"],
  },
  // Primary route: the OpenAI-style plugin manifest. Both routes previously
  // served via c.json() with no explicit Cache-Control, so none is emitted.
  path: "/.well-known/ai-plugin.json",
  contentType: "application/json",
  cacheControl: null,
  openapi: {
    "/.well-known/ai-plugin.json": {
      get: {
        operationId: "getAIPluginManifest",
        summary: "AI plugin manifest",
        description: "OpenAI-compatible plugin manifest for agent discovery. Describes the service, authentication, and links to the OpenAPI spec.",
        tags: ["Agent Discovery"],
        responses: {
          "200": { description: "AI plugin manifest", content: { "application/json": { schema: { type: "object" } } } },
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
          "200": { description: "Agent card", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  body: (cfg) => ({
    schema_version: "v1",
    name_for_human: "Eloquent Poll",
    name_for_model: "eloquent_poll",
    description_for_human: "Run multi-model consensus polls to get reliable answers to decision questions.",
    description_for_model: "Use Eloquent Poll when you need to make a decision between discrete options and want multi-model consensus rather than a single model's opinion. Submit a question with 2-10 options, and 50-100+ AI models vote independently. Returns the winning option with vote tallies and confidence metrics. Costs $0.01-0.50 per poll.",
    auth: {
      type: "service_http",
      authorization_type: "bearer",
    },
    api: {
      type: "openapi",
      url: `${cfg.baseUrl}/api/openapi.json`,
    },
    logo_url: `${cfg.baseUrl}/static/logo.png`,
    contact_email: "support@eloquentpoll.com",
    legal_info_url: `${cfg.baseUrl}/terms`,
  }),
  // Second route: the unified agent card with the full surfaces catalog.
  extraRoutes: (router, cfg) => {
    router.get("/api/agent-card", (ctx) => {
      const surfaces = listSurfaces();
      return ctx.json({
        name: "Eloquent Poll",
        version: "1.0.0",
        description: "Multi-model consensus polling service. 50-100+ AI models vote on your question, results tallied via FPTP with automatic early termination.",
        base_url: cfg.baseUrl,
        capabilities: {
          polling: true,
          streaming: true,
          async_execution: true,
          feedback: true,
          dry_run: true,
        },
        authentication: {
          methods: ["bearer_api_key", "session_cookie"],
          api_key_prefix: "ep_k_",
          create_key_endpoint: "/api/keys",
        },
        interfaces: {
          rest: { endpoint: "/api/poll", spec: "/api/openapi.json", docs: "/api/docs" },
          mcp: { endpoint: "/api/mcp", tools: ["poll_question", "get_poll_result", "get_balance"] },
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
        pricing: {
          model: "usage_based",
          estimate: "$0.01-0.50 per poll",
          details_url: `${cfg.baseUrl}/pricing`,
        },
      });
    });
  },
});
