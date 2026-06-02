import { collectTools } from "../registry.js";
import type { Handler, SurfaceRegistration } from "../types.js";

export const a2aAgentCardSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "a2a_agent_card",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "A2A agent card at /.well-known/agent.json (and agent-card.json alias)",
    user_story:
      "As an A2A client, I fetch /.well-known/agent.json to discover the agent's skills, auth, and I/O modes, because the A2A protocol standardizes agent discovery.",
    artifacts: ["GET /.well-known/agent.json", "GET /.well-known/agent-card.json"],
    detection_rule: "GET request to /.well-known/agent.json or /.well-known/agent-card.json",
    standard_refs: ["Google A2A Protocol"],
  },
  openapi: {
    "/.well-known/agent.json": {
      get: {
        operationId: "getA2AAgentCard",
        summary: "A2A agent card",
        description: "Returns the A2A agent card describing skills and capabilities.",
        tags: ["Agent Discovery"],
        responses: {
          "200": { description: "A2A agent card", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  mount(router, { config }) {
    const card = () => ({
      name: config.serviceName,
      description: `Agent-facing surfaces for ${config.serviceName}.`,
      url: config.baseUrl.replace(/\/$/, ""),
      version: "1.0.0",
      capabilities: { streaming: false, pushNotifications: false },
      authentication: { schemes: config.authServer ? ["bearer"] : ["none"] },
      defaultInputModes: ["application/json"],
      defaultOutputModes: ["application/json"],
      skills: collectTools().map((t) => ({
        id: t.name,
        name: t.name,
        description: t.description,
        tags: [t.name],
      })),
    });

    const handler: Handler = (ctx) => {
      ctx.setHeader("Cache-Control", "public, max-age=86400");
      return ctx.json(card());
    };

    router.get("/.well-known/agent.json", handler);
    router.get("/.well-known/agent-card.json", handler);
  },
};
