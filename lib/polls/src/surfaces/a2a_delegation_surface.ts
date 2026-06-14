import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { requireAuth } from "../middleware/auth.js";
import { getAuth } from "eloquentsurfaces/auth";
import { executePoll, InsufficientBalanceError } from "../lib/poll-service.js";
import { parsePollInput } from "../lib/poll-validation.js";
import { config } from "../config.js";

export const a2aDelegationSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "a2a_delegation_surface",
    category: "standard",
    user_types: ["coding_agent"],
    description: "Google A2A agent card and task endpoint for agent-to-agent delegation",
    user_story:
      "As a delegating agent on Google A2A, I fetch the agent card and POST tasks to the standard endpoint so I hand off poll work using the same protocol as other agents, because my orchestrator expects A2A-shaped discovery and execution.",
    artifacts: ["GET /.well-known/agent.json", "POST /api/a2a/tasks/send"],
    detection_rule: "GET request to /.well-known/agent.json or POST to /api/a2a/tasks/send",
    standard_refs: ["Google A2A Protocol"],
  },
  openapi: {
    "/.well-known/agent.json": {
      get: {
        operationId: "getA2AAgentCard",
        summary: "Google A2A agent card",
        description: "Returns the A2A agent card describing this service's capabilities, skills, and authentication requirements.",
        tags: ["Agent Discovery"],
        responses: {
          "200": { description: "A2A agent card", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
    "/api/a2a/tasks/send": {
      post: {
        operationId: "sendA2ATask",
        summary: "Send A2A task",
        description: "Submit a poll task via Google A2A protocol. Message parts should contain JSON with question and options fields.",
        tags: ["Agent Discovery"],
        security: [{ bearerApiKey: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object" } } },
        },
        responses: {
          "200": { description: "Task completed", content: { "application/json": { schema: { type: "object" } } } },
          "400": { description: "Invalid input", content: { "application/json": { schema: { type: "object" } } } },
          "402": { description: "Insufficient balance", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  mount(app: Hono) {
    // Agent card per Google A2A spec
    app.get("/.well-known/agent.json", (c) => {
      return c.json({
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
      });
    });

    // A2A task endpoint
    app.post("/api/a2a/tasks/send", requireAuth, async (c) => {
      const body = await c.req.json<{
        id?: string;
        message?: {
          role?: string;
          parts?: Array<{ type?: string; text?: string }>;
        };
        metadata?: Record<string, unknown>;
      }>();

      // Extract question and options from the task message
      const textPart = body.message?.parts?.find((p) => p.type === "text");
      if (!textPart?.text) {
        return c.json({
          id: body.id,
          status: { state: "failed" },
          error: { code: "INVALID_INPUT", message: "Task message must contain a text part with question and options" },
        }, 400);
      }

      // Parse the text for question and options
      // Expected format: JSON with question and options fields
      let question: string;
      let options: string[];
      try {
        const raw = JSON.parse(textPart.text) as { question?: string; options?: unknown };
        const validated = parsePollInput({ question: raw.question, options: raw.options });
        if (!validated.ok) {
          return c.json({
            id: body.id,
            status: { state: "failed" },
            error: { code: "INVALID_INPUT", message: validated.error },
          }, 400);
        }
        question = validated.question;
        options = validated.options;
      } catch {
        return c.json({
          id: body.id,
          status: { state: "failed" },
          error: { code: "INVALID_INPUT", message: "Text part must be JSON with {question, options} fields" },
        }, 400);
      }

      const auth = getAuth(c);

      try {
        const result = await executePoll({
          userId: auth?.specialistId ?? "",
          email: auth?.email ?? "",
          question,
          options,
          surface: "a2a_delegation_surface",
        });

        return c.json({
          id: body.id,
          status: { state: "completed" },
          artifacts: [{
            name: "poll_result",
            parts: [{
              type: "text",
              text: JSON.stringify({
                poll_id: result.pollId,
                status: result.status,
                winning_option: result.winningOption,
                is_tie: result.isTie,
                tally: result.tally,
                models_succeeded: result.modelsSucceeded,
              }),
            }],
          }],
        });
      } catch (err) {
        if (err instanceof InsufficientBalanceError) {
          return c.json({
            id: body.id,
            status: { state: "failed" },
            error: { code: "PAYMENT_REQUIRED", message: err.message },
          }, 402);
        }
        return c.json({
          id: body.id,
          status: { state: "failed" },
          error: { code: "INTERNAL_ERROR", message: "Poll execution failed" },
        }, 500);
      }
    });
  },
};