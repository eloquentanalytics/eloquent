import { documentSurfaceRegistration } from "./_document_surface.js";
import { config } from "../config.js";

export const a2aAgentCardAliasSurface = documentSurfaceRegistration({
  metadata: {
    pattern_id: "a2a_agent_card_alias_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "Alias /.well-known/agent-card.json to /.well-known/agent.json for newer A2A clients",
    user_story:
      "As a newer A2A client, I look for /.well-known/agent-card.json per the latest spec revision so I discover the agent card without trying the legacy path, because the ecosystem is transitioning to agent-card.json.",
    artifacts: ["GET /.well-known/agent-card.json"],
    detection_rule: "GET request to /.well-known/agent-card.json returns A2A agent card",
    standard_refs: ["Google A2A Protocol"],
  },
  path: "/.well-known/agent-card.json",
  contentType: "application/json",
  cacheControl: null,
  openapi: {
    "/.well-known/agent-card.json": {
      get: {
        operationId: "getA2AAgentCardAlias",
        summary: "A2A agent card (alias)",
        description: "Alias for /.well-known/agent.json. Returns the same A2A agent card for newer clients.",
        tags: ["Agent Discovery"],
        responses: {
          "200": { description: "A2A agent card", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  body: () => ({
    name: "Eloquent Poll",
    description: "Multi-model consensus polling service. Submit a question with discrete options, AI models vote, results tallied via FPTP.",
    url: config.APP_BASE_URL,
    version: "1.0.0",
    capabilities: {
      streaming: false,
      pushNotifications: false,
    },
    authentication: {
      schemes: ["bearer"],
    },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills: [
      {
        id: "poll_question",
        name: "Poll Question",
        description: "Submit a question with 2-10 options. Multiple AI models vote independently. Returns consensus result with tally.",
        tags: ["polling", "consensus", "decision-making", "multi-model"],
        examples: [
          "Which programming language is best for web APIs?",
          "Should we use PostgreSQL or MongoDB?",
        ],
      },
    ],
  }),
});
