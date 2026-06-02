import type { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { config } from "../config.js";

registerSurface({
  metadata: {
    pattern_id: "mcp_server_card_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "MCP Server Card (SEP-1649) for Model Context Protocol server discovery",
    user_story:
      "As an MCP client performing server discovery, I fetch /.well-known/mcp/server-card.json to learn the server's capabilities, transport endpoint, and authentication requirements, because SEP-1649 standardizes MCP server metadata.",
    artifacts: ["GET /.well-known/mcp/server-card.json"],
    detection_rule: "GET request to /.well-known/mcp/server-card.json",
    standard_refs: ["SEP-1649"],
  },
  openapi: {
    "/.well-known/mcp/server-card.json": {
      get: {
        operationId: "getMcpServerCard",
        summary: "MCP Server Card (SEP-1649)",
        description: "Model Context Protocol server card describing server info, transport endpoint, capabilities (tools, resources, prompts), and authentication requirements.",
        tags: ["Discovery"],
        responses: {
          "200": {
            description: "MCP server card",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/.well-known/mcp/server-card.json", (c) => {
      const serverCard = {
        $schema: "https://raw.githubusercontent.com/modelcontextprotocol/modelcontextprotocol/refs/heads/main/schema/server-card-schema.json",
        serverInfo: {
          name: "eloquent-poll",
          version: "1.0.0",
          description: "Multi-model consensus polling service via MCP",
        },
        transport: {
          type: "http",
          endpoint: `${config.APP_BASE_URL}/api/mcp`,
          method: "POST",
        },
        capabilities: {
          tools: {
            available: true,
            listChanges: false,
          },
          resources: {
            available: false,
          },
          prompts: {
            available: false,
          },
        },
        tools: [
          {
            name: "poll_question",
            description: "Submit a poll question with discrete options. AI models vote on their preferred option using First Past the Post.",
            inputSchema: {
              type: "object",
              properties: {
                question: {
                  type: "string",
                  description: "The question to poll models on",
                },
                options: {
                  type: "array",
                  items: { type: "string" },
                  description: "The options to vote on (2-10 choices)",
                },
                preset: {
                  type: "string",
                  description: "Tag-based model preset (e.g. generalist, efficient, frontier_quality). Default: generalist",
                },
                confidence_threshold: {
                  type: "number",
                  description: "Confidence threshold for early termination (0-1, default: 0.95)",
                },
                max_cost_usd: {
                  type: "number",
                  description: "Maximum cost in USD (default: 1.00)",
                },
              },
              required: ["question", "options"],
            },
          },
          {
            name: "get_poll_result",
            description: "Retrieve a previous poll result by its ID",
            inputSchema: {
              type: "object",
              properties: {
                result_id: {
                  type: "string",
                  description: "The poll result ID",
                },
              },
              required: ["result_id"],
            },
          },
          {
            name: "get_balance",
            description: "Check your remaining account balance",
            inputSchema: {
              type: "object",
              properties: {},
            },
          },
        ],
        authentication: {
          type: "bearer",
          description: "Bearer token authentication via Authorization header",
          tokenEndpoint: `${config.APP_BASE_URL}/api/keys`,
        },
      };

      c.header("Content-Type", "application/json");
      c.header("Cache-Control", "public, max-age=86400");
      return c.json(serverCard);
    });
  },
});
