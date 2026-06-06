import { collectTools } from "../registry.js";
import type { SurfaceRegistration } from "../types.js";

export const mcpServerCardSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "mcp_server_card",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "MCP Server Card (SEP-1649) for Model Context Protocol server discovery",
    user_story:
      "As an MCP client performing server discovery, I fetch /.well-known/mcp/server-card.json to learn the server's capabilities, transport endpoint, and tools, because SEP-1649 standardizes MCP server metadata.",
    artifacts: ["GET /.well-known/mcp/server-card.json"],
    detection_rule: "GET request to /.well-known/mcp/server-card.json",
    standard_refs: ["SEP-1649", "Model Context Protocol"],
  },
  openapi: {
    "/.well-known/mcp/server-card.json": {
      get: {
        operationId: "getMcpServerCard",
        summary: "MCP Server Card (SEP-1649)",
        description: "MCP server card describing server info, transport endpoint, capabilities, and tools.",
        tags: ["Discovery"],
        responses: {
          "200": { description: "MCP server card", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  mount(router, { config }) {
    const handler = (ctx: import("../types.js").RequestContext) => {
      const base = config.baseUrl.replace(/\/$/, "");
      const tools = collectTools().map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        ...(t.annotations ? { annotations: t.annotations } : {}),
      }));
      ctx.setHeader("Cache-Control", "public, max-age=86400");
      return ctx.json({
        serverInfo: { name: config.serviceName, version: "1.0.0" },
        transport: { type: "http", endpoint: `${base}/api/mcp`, method: "POST" },
        capabilities: { tools: { available: tools.length > 0, listChanges: false } },
        tools,
      });
    };
    router.get("/.well-known/mcp/server-card.json", handler);
    // Alias for the shorthand SEP-1649 path; mirrors the canonical card so
    // clients that probe either path get the same content (no redirect, so
    // CORS-strict callers don't need follow-redirect).
    router.get("/.well-known/mcp.json", handler);
  },
};
