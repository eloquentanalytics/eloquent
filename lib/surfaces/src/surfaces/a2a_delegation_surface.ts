/**
 * a2a_delegation_surface — Google A2A agent card and task endpoint for
 * agent-to-agent delegation.
 *
 * Serves the A2A agent card at /.well-known/agent.json for discovery, and
 * accepts task submissions at POST /api/a2a/tasks/send. The task endpoint
 * requires a non-anonymous principal (bearer authentication): requests that
 * resolve to an anonymous principal are rejected with 401. Task messages must
 * carry a text part containing JSON with the tool arguments; the surface
 * dispatches to the first registered tool via ctx.dispatch().
 *
 * References:
 * (Google A2A Protocol — https://google.github.io/A2A/)
 */

import { collectTools } from "../registry.js";
import type { SurfaceRegistration, ToolCall } from "../types.js";

export const a2aDelegationSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "a2a_delegation_surface",
    category: "standard",
    user_types: ["coding_agent"],
    description:
      "Google A2A agent card and task endpoint for agent-to-agent delegation",
    user_story:
      "As a delegating agent on Google A2A, I fetch the agent card and POST tasks to the standard endpoint so I hand off work using the same protocol as other agents, because my orchestrator expects A2A-shaped discovery and execution.",
    artifacts: [
      "GET /.well-known/agent.json",
      "POST /api/a2a/tasks/send",
    ],
    detection_rule:
      "GET request to /.well-known/agent.json or POST to /api/a2a/tasks/send",
    standard_refs: ["Google A2A Protocol"],
  },
  openapi: {
    "/.well-known/agent.json": {
      get: {
        operationId: "getA2AAgentCard",
        summary: "Google A2A agent card",
        description:
          "Returns the A2A agent card describing this service's capabilities, skills, and authentication requirements.",
        tags: ["Agent Discovery"],
        responses: {
          "200": {
            description: "A2A agent card",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
    "/api/a2a/tasks/send": {
      post: {
        operationId: "sendA2ATask",
        summary: "Send A2A task",
        description:
          "Submit a task via Google A2A protocol. Message parts should contain JSON with tool arguments.",
        tags: ["Agent Discovery"],
        security: [{ bearerApiKey: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object" } } },
        },
        responses: {
          "200": {
            description: "Task completed",
            content: { "application/json": { schema: { type: "object" } } },
          },
          "400": {
            description: "Invalid input",
            content: { "application/json": { schema: { type: "object" } } },
          },
          "401": {
            description: "Unauthorized",
            content: { "application/json": { schema: { type: "object" } } },
          },
          "500": {
            description: "Internal error",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },

  mount(router, { config }) {
    // Agent card per Google A2A spec
    router.get("/.well-known/agent.json", (ctx) => {
      const tools = collectTools();
      ctx.setHeader("Cache-Control", "public, max-age=86400");
      return ctx.json({
        name: config.serviceName,
        description: `Agent-facing task delegation surface for ${config.serviceName}.`,
        url: config.baseUrl.replace(/\/$/, ""),
        version: "1.0.0",
        capabilities: {
          streaming: false,
          pushNotifications: false,
        },
        authentication: {
          schemes: config.authServer ? ["bearer"] : ["none"],
        },
        defaultInputModes: ["application/json"],
        defaultOutputModes: ["application/json"],
        skills: tools.map((t) => ({
          id: t.name,
          name: t.name,
          description: t.description,
          tags: [t.name],
        })),
      });
    });

    // A2A task endpoint — requires authenticated (non-anonymous) principal
    router.post("/api/a2a/tasks/send", async (ctx) => {
      // Auth check via principal.kind: anonymous callers are rejected
      if (ctx.principal.kind === "anonymous") {
        return ctx.json(
          {
            status: { state: "failed" },
            error: {
              code: "UNAUTHORIZED",
              message: "Authentication is required to submit A2A tasks.",
            },
          },
          401,
        );
      }

      const body = await ctx.jsonBody<{
        id?: string;
        message?: {
          role?: string;
          parts?: Array<{ type?: string; text?: string }>;
        };
        metadata?: Record<string, unknown>;
      }>();

      // Extract arguments from the task message text part
      const textPart = body.message?.parts?.find((p) => p.type === "text");
      if (!textPart?.text) {
        return ctx.json(
          {
            id: body.id,
            status: { state: "failed" },
            error: {
              code: "INVALID_INPUT",
              message:
                "Task message must contain a text part with tool arguments",
            },
          },
          400,
        );
      }

      // Parse the text part as JSON tool arguments
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(textPart.text) as Record<string, unknown>;
      } catch {
        return ctx.json(
          {
            id: body.id,
            status: { state: "failed" },
            error: {
              code: "INVALID_INPUT",
              message: "Text part must be valid JSON",
            },
          },
          400,
        );
      }

      // Resolve the tool to dispatch: use the first registered tool, or "mirror"
      const tools = collectTools();
      const toolName = tools[0]?.name ?? "mirror";

      const call: ToolCall = {
        tool: toolName,
        args,
        surface_id: "a2a_delegation_surface",
        principal: ctx.principal,
        request_id: ctx.get<string>("requestId") ?? "",
      };

      try {
        const { result } = await ctx.dispatch(call);
        return ctx.json({
          id: body.id,
          status: { state: "completed" },
          artifacts: [
            {
              name: "task_result",
              parts: [
                {
                  type: "text",
                  text: JSON.stringify(result),
                },
              ],
            },
          ],
        });
      } catch (err) {
        return ctx.fail(err);
      }
    });
  },
};
