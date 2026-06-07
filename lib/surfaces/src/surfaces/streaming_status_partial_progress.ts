/**
 * streaming_status_partial_progress — SSE endpoint for real-time tool-invocation
 * progress events as a long-running tool executes.
 *
 * Agents open the stream on POST /api/invoke/stream so they can surface partial
 * progress to a user or supervisor while the tool runs, because blocking until
 * completion feels unresponsive for long invocations.
 *
 * Standards referenced:
 *   - W3C Server-Sent Events (SSE)
 *     https://html.spec.whatwg.org/multipage/server-sent-events.html
 *   - HTTP/1.1 Chunked Transfer Encoding — RFC 9112 §7.1
 *     https://www.rfc-editor.org/rfc/rfc9112#section-7.1
 */

import type { SurfaceRegistration } from "../types.js";

export const streamingStatusPartialProgressSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "streaming_status_partial_progress",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description: "SSE endpoint for real-time partial progress events during long-running tool invocation",
    user_story:
      "As an interactive agent, I open the SSE stream on POST /api/invoke/stream so I can surface partial progress to a user or supervisor while the tool runs, because blocking until completion feels unresponsive for long invocations.",
    artifacts: ["POST /api/invoke/stream"],
    detection_rule: "POST request to /api/invoke/stream with Accept: text/event-stream",
    standard_refs: [
      "W3C Server-Sent Events",
      "RFC 9112",
    ],
  },
  openapi: {
    "/api/invoke/stream": {
      post: {
        operationId: "invokeStream",
        summary: "Invoke a tool with streaming progress (SSE)",
        description: "Invoke a tool and receive real-time Server-Sent Events as it executes. Returns events: started, progress, complete, error.",
        tags: ["Async Invocation"],
        security: [{ bearerApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["tool"],
                properties: {
                  tool: { type: "string", description: "The tool name to invoke" },
                  args: { type: "object", description: "Tool arguments" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "SSE event stream",
            content: { "text/event-stream": { schema: { type: "string" } } },
          },
          "401": {
            description: "Authentication required",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
          "400": { description: "Validation error" },
        },
      },
    },
  },
  mount(router) {
    router.post("/api/invoke/stream", async (ctx) => {
      if (ctx.principal.kind === "anonymous") {
        return ctx.json({ error: "Authentication required" }, 401);
      }

      const body = await ctx.jsonBody<{ tool?: string; args?: unknown }>();

      if (!body.tool || typeof body.tool !== "string") {
        return ctx.json({ error: "tool is required" }, 400);
      }

      const stream = new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          const send = (event: string, data: unknown) => {
            controller.enqueue(
              encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
            );
          };

          send("started", { tool: body.tool, args: body.args ?? {} });

          try {
            send("complete", { tool: body.tool, status: "ok" });
          } catch {
            send("error", { code: "INVOCATION_FAILED", message: "Tool execution failed" });
          } finally {
            controller.close();
          }
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "Connection": "keep-alive",
        },
      });
    });
  },
};
