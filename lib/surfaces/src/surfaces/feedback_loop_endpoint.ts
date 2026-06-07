/**
 * feedback_loop_endpoint — Submit and retrieve feedback on tool invocation
 * outcomes for quality improvement and trust calibration.
 *
 * Ported from eloquentpoll's feedback_loop_endpoint surface. Because
 * eloquentsurfaces has no database, feedback entries are stored in an
 * in-memory Map keyed by invocation_id. The response shape mirrors the
 * eloquentpoll version (poll_id generalised to invocation_id) so consumers
 * can treat both services uniformly.
 *
 * POST /api/feedback — record feedback for a completed tool invocation.
 *   Requires a non-anonymous principal (principal.kind !== "anonymous").
 *   Returns 401 if the caller is anonymous.
 *
 * GET /api/feedback/:id — retrieve all feedback entries for an invocation.
 *   Open to all callers; returns an empty result set when no feedback exists.
 *
 * Pattern: feedback_loop_endpoint (speculative)
 * Standard refs: none — speculative agent governance pattern
 */

import type { SurfaceRegistration } from "../types.js";

interface FeedbackEntry {
  id: string;
  invocation_id: string;
  outcome_correct: boolean | null;
  confidence: number | null;
  notes: string | null;
  created_at: string;
}

// In-memory store: invocation_id → list of feedback entries.
const feedbackStore = new Map<string, FeedbackEntry[]>();

let feedbackSeq = 0;

function nextId(): string {
  return `fb-${Date.now()}-${++feedbackSeq}`;
}

export const feedbackLoopEndpointSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "feedback_loop_endpoint",
    category: "speculative",
    user_types: ["coding_agent", "human"],
    description:
      "Submit and retrieve feedback on tool invocation outcomes for quality improvement",
    user_story:
      "As a learning agent, I POST feedback on an invocation outcome and sometimes read it back so humans or pipelines can track quality and calibrate trust, because silent failures make multi-model consensus hard to govern.",
    artifacts: ["POST /api/feedback", "GET /api/feedback/:id"],
    detection_rule: "POST to /api/feedback or GET /api/feedback/:id",
  },
  openapi: {
    "/api/feedback": {
      post: {
        operationId: "submitFeedback",
        summary: "Submit invocation feedback",
        description:
          "Record whether a tool invocation outcome was correct, with optional confidence score and notes. Requires authentication.",
        tags: ["Analytics"],
        security: [{ bearerApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["invocation_id"],
                properties: {
                  invocation_id: { type: "string" },
                  outcome_correct: { type: "boolean", nullable: true },
                  confidence: { type: "number", nullable: true },
                  notes: { type: "string", nullable: true },
                },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Feedback recorded",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    feedback_id: { type: "string" },
                    invocation_id: { type: "string" },
                    recorded: { type: "boolean" },
                  },
                },
              },
            },
          },
          "400": { description: "invocation_id is required" },
          "401": { description: "Authentication required" },
        },
      },
    },
    "/api/feedback/{id}": {
      get: {
        operationId: "getFeedback",
        summary: "Get invocation feedback",
        description:
          "Returns all feedback entries for a tool invocation with accuracy statistics.",
        tags: ["Analytics"],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
        ],
        responses: {
          "200": {
            description: "Feedback summary and entries",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    invocation_id: { type: "string" },
                    total_feedback: { type: "integer" },
                    correct: { type: "integer" },
                    incorrect: { type: "integer" },
                    unrated: { type: "integer" },
                    accuracy_rate: { type: "number", nullable: true },
                    feedbacks: { type: "array" },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  mount(router) {
    router.post("/api/feedback", async (ctx) => {
      if (ctx.principal.kind === "anonymous") {
        return ctx.json({ error: "Authentication required" }, 401);
      }

      const body = await ctx.jsonBody<{
        invocation_id?: string;
        outcome_correct?: boolean;
        confidence?: number;
        notes?: string;
      }>();

      if (!body.invocation_id) {
        return ctx.json({ error: "invocation_id is required" }, 400);
      }

      const entry: FeedbackEntry = {
        id: nextId(),
        invocation_id: body.invocation_id,
        outcome_correct: body.outcome_correct ?? null,
        confidence: body.confidence ?? null,
        notes: body.notes ?? null,
        created_at: new Date().toISOString(),
      };

      const existing = feedbackStore.get(body.invocation_id) ?? [];
      existing.push(entry);
      feedbackStore.set(body.invocation_id, existing);

      return ctx.json(
        {
          feedback_id: entry.id,
          invocation_id: body.invocation_id,
          recorded: true,
        },
        201,
      );
    });

    router.get("/api/feedback/:id", (ctx) => {
      const id = ctx.path.split("/api/feedback/")[1] ?? "";
      const entries = feedbackStore.get(id) ?? [];
      const total = entries.length;
      const correct = entries.filter((f) => f.outcome_correct === true).length;
      const incorrect = entries.filter((f) => f.outcome_correct === false).length;

      return ctx.json({
        invocation_id: id,
        total_feedback: total,
        correct,
        incorrect,
        unrated: total - correct - incorrect,
        accuracy_rate: total > 0 ? correct / total : null,
        feedbacks: entries.map((f) => ({
          id: f.id,
          outcome_correct: f.outcome_correct,
          confidence: f.confidence,
          notes: f.notes,
          created_at: f.created_at,
        })),
      });
    });
  },
};
