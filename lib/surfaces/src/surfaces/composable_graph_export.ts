/**
 * Reference: eloquentpoll src/surfaces/composable_graph_export.ts
 * Ported to eloquentsurfaces patterns: framework-neutral SurfaceRegistration,
 * config.serviceName / config.baseUrl replacing hardcoded values, and tool
 * schemas derived generically from collectTools() rather than poll-specific
 * field definitions.
 */

import { collectTools } from "../registry.js";
import type { SurfaceRegistration } from "../types.js";

export const composableGraphExportSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "composable_graph_export",
    category: "speculative",
    user_types: ["coding_agent", "human"],
    description:
      "Export the service as a composable graph node (JSON Schema, OpenAPI ref, LangChain Tool spec)",
    user_story:
      "As an agent composing LangGraph-style workflows, I fetch node-spec so I can embed this service as a typed node, because graph builders need machine-readable ports to wire tools together without hand-crafting schemas.",
    artifacts: ["GET /api/graph/node-spec"],
    detection_rule: "GET request to /api/graph/node-spec",
    standard_refs: ["LangChain Tool spec", "OpenAPI 3.x", "JSON Schema Draft-07"],
  },
  openapi: {
    "/api/graph/node-spec": {
      get: {
        operationId: "getGraphNodeSpec",
        summary: "Graph node specification",
        description:
          "Returns this service as a composable graph node with JSON Schema, OpenAPI ref, and LangChain Tool spec formats.",
        tags: ["Developer Tools"],
        responses: {
          "200": {
            description: "Node specifications in multiple formats",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
  mount(router, { config }) {
    router.get("/api/graph/node-spec", (ctx) => {
      const base = config.baseUrl.replace(/\/$/, "");
      const tools = collectTools();

      // Derive a stable node name: first registered tool name, else serviceName slug.
      const primaryTool = tools[0];
      const nodeName = primaryTool
        ? primaryTool.name
        : config.serviceName.toLowerCase().replace(/\s+/g, "_");

      const description = primaryTool
        ? primaryTool.description
        : `Invoke ${config.serviceName}`;

      const inputSchema = primaryTool?.inputSchema ?? { type: "object", additionalProperties: true };
      const outputSchema = primaryTool?.outputSchema ?? { type: "object", additionalProperties: true };

      // Build langchain_tool.parameters: required array only when present in inputSchema.
      const inputSchemaObj = inputSchema as Record<string, unknown>;
      const langchainParams: Record<string, unknown> = {
        type: "object",
        properties: inputSchemaObj.properties ?? {},
      };
      if (Array.isArray(inputSchemaObj.required) && inputSchemaObj.required.length > 0) {
        langchainParams.required = inputSchemaObj.required;
      }

      return ctx.json({
        json_schema: {
          name: nodeName,
          description,
          input: inputSchema,
          output: outputSchema,
        },
        openapi_ref: `${base}/api/openapi.json`,
        langchain_tool: {
          name: nodeName,
          description,
          parameters: langchainParams,
        },
      });
    });
  },
};
