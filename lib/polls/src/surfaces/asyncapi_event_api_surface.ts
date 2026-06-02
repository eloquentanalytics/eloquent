import type { Hono } from "hono";
import { registerSurface } from "./registry.js";
import { config } from "../config.js";

registerSurface({
  metadata: {
    pattern_id: "asyncapi_event_api_surface",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "AsyncAPI 3.0 specification describing the SSE streaming poll endpoint",
    user_story:
      "As an agent integrating with event-driven APIs, I fetch /asyncapi.json to discover streaming channels, message schemas, and protocols, because AsyncAPI is the standard for describing message-driven APIs.",
    artifacts: ["GET /asyncapi.json"],
    detection_rule: "GET request to /asyncapi.json returns valid AsyncAPI document",
    standard_refs: ["AsyncAPI 3.0 Specification"],
  },
  openapi: {
    "/asyncapi.json": {
      get: {
        operationId: "getAsyncApiSpec",
        summary: "AsyncAPI specification for SSE streaming",
        description: "Returns the AsyncAPI 3.0 specification describing the Server-Sent Events streaming endpoint.",
        tags: ["Discovery"],
        responses: {
          "200": {
            description: "AsyncAPI specification",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/asyncapi.json", (c) => {
      const spec = {
        asyncapi: "3.0.0",
        info: {
          title: "Eloquent Poll Streaming API",
          version: "1.0.0",
          description: "Real-time poll progress events via Server-Sent Events. POST a poll request and receive streaming updates as models vote.",
        },
        servers: {
          production: {
            host: new URL(config.APP_BASE_URL).host,
            protocol: "https",
            description: "Production SSE endpoint",
          },
        },
        channels: {
          pollStream: {
            address: "/api/poll/stream",
            messages: {
              started: { $ref: "#/components/messages/PollStarted" },
              complete: { $ref: "#/components/messages/PollComplete" },
              error: { $ref: "#/components/messages/PollError" },
            },
            description: "SSE stream of poll progress events. POST with poll parameters to start.",
          },
        },
        operations: {
          streamPoll: {
            action: "receive",
            channel: { $ref: "#/channels/pollStream" },
            summary: "Receive real-time poll events",
            description: "Subscribe by POSTing poll parameters. Receive SSE events as models vote.",
          },
        },
        components: {
          messages: {
            PollStarted: {
              name: "started",
              title: "Poll Started",
              contentType: "application/json",
              payload: {
                type: "object",
                properties: {
                  event: { type: "string", const: "started" },
                  poll_id: { type: "string" },
                  models_requested: { type: "integer" },
                },
              },
            },
            PollComplete: {
              name: "complete",
              title: "Poll Complete",
              contentType: "application/json",
              payload: {
                type: "object",
                properties: {
                  event: { type: "string", const: "complete" },
                  poll_id: { type: "string" },
                  winning_option: { type: "string" },
                  is_tie: { type: "boolean" },
                  tally: { type: "object", additionalProperties: { type: "integer" } },
                  early_terminated: { type: "boolean" },
                  termination_reason: { type: "string" },
                  models_succeeded: { type: "integer" },
                  models_skipped: { type: "integer" },
                },
              },
            },
            PollError: {
              name: "error",
              title: "Poll Error",
              contentType: "application/json",
              payload: {
                type: "object",
                properties: {
                  event: { type: "string", const: "error" },
                  error: { type: "string" },
                },
              },
            },
          },
        },
      };

      c.header("Cache-Control", "public, max-age=86400");
      return c.json(spec);
    });
  },
});
