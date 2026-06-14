import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { requireAuth } from "../middleware/auth.js";
import { getAuth } from "eloquentsurfaces/auth";
import { executePoll, InsufficientBalanceError } from "../lib/poll-service.js";
import { parsePollInput } from "../lib/poll-validation.js";

export const streamingStatusPartialProgressSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "streaming_status_partial_progress",
    category: "emerging",
    user_types: ["coding_agent", "browser_agent"],
    description: "SSE endpoint for real-time poll progress events as models respond",
    user_story:
      "As an interactive agent, I open the SSE stream on POST /api/poll/stream so I can surface partial progress to a user or supervisor while votes arrive, because blocking until completion feels unresponsive for long polls.",
    artifacts: ["POST /api/poll/stream"],
    detection_rule: "POST request to /api/poll/stream with Accept: text/event-stream",
  },
  openapi: {
    "/api/poll/stream": {
      post: {
        operationId: "createStreamingPoll",
        summary: "Create streaming poll (SSE)",
        description: "Create a poll with real-time Server-Sent Events. Returns events: started, complete, error.",
        tags: ["Async Polling"],
        security: [{ bearerApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["question", "options"],
                properties: {
                  question: { type: "string" },
                  options: { type: "array", items: { type: "string" }, minItems: 2 },
                  preset: { type: "string", description: "Tag-based model preset (e.g. generalist, efficient, frontier_quality)" },
                  confidence_threshold: { type: "number" },
                  max_cost_usd: { type: "number" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "SSE event stream", content: { "text/event-stream": { schema: { type: "string" } } } },
          "400": { description: "Validation error" },
        },
      },
    },
  },
  mount(app: Hono) {
    app.post("/api/poll/stream", requireAuth, async (c) => {
      const body = await c.req.json<{
        question: string;
        options: string[];
        poll_type?: string;
        preset?: string;
        confidence_threshold?: number;
        max_cost_usd?: number;
      }>();

      const parsed = parsePollInput(body);
      if (!parsed.ok) {
        return c.json({ error: parsed.error }, 400);
      }
      const { question, options } = parsed;

      const auth = getAuth(c);
      const userId = auth?.specialistId ?? "";

      // Use ReadableStream for SSE
      const stream = new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          const send = (event: string, data: unknown) => {
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          };

          send("started", { question, options });

          try {
            const result = await executePoll({
              userId,
              email: auth?.email ?? "",
              question,
              options,
              pollType: body.poll_type,
              preset: body.preset,
              confidenceThreshold: body.confidence_threshold,
              maxCostUsd: body.max_cost_usd,
              surface: "streaming_status_partial_progress",
            });

            send("complete", {
              poll_id: result.pollId,
              status: result.status,
              winning_option: result.winningOption,
              is_tie: result.isTie,
              tally: result.tally,
              models_succeeded: result.modelsSucceeded,
              models_requested: result.modelsRequested,
              early_terminated: result.earlyTerminated,
              termination_reason: result.terminationReason,
              timing: result.timing,
              costs: result.costs,
            });
          } catch (err) {
            if (err instanceof InsufficientBalanceError) {
              send("error", { code: "INSUFFICIENT_BALANCE", message: err.message });
            } else {
              send("error", { code: "POLL_FAILED", message: "Poll execution failed" });
            }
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