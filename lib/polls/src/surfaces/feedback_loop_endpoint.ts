import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { requireAuth } from "../middleware/auth.js";
import { getAuth } from "eloquentsurfaces/auth";
import { db, pollFeedback, epResults } from "../db.js";
import { eq } from "drizzle-orm";

export const feedbackLoopEndpointSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "feedback_loop_endpoint",
    category: "speculative",
    user_types: ["coding_agent", "human"],
    description: "Submit and retrieve feedback on poll outcomes for quality improvement",
    user_story:
      "As a learning agent, I POST feedback on a poll outcome and sometimes read it back so humans or pipelines can track quality and calibrate trust, because silent failures make multi-model consensus hard to govern.",
    artifacts: ["POST /api/feedback", "GET /api/feedback/:pollId"],
    detection_rule: "POST to /api/feedback or GET /api/feedback/:pollId",
  },
  openapi: {
    "/api/feedback": {
      post: {
        operationId: "submitFeedback",
        summary: "Submit poll feedback",
        description: "Record whether a poll outcome was correct, with optional confidence score and notes.",
        tags: ["Analytics"],
        security: [{ bearerApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["poll_id"],
                properties: {
                  poll_id: { type: "string" },
                  outcome_correct: { type: "boolean", nullable: true },
                  confidence: { type: "number", nullable: true },
                  notes: { type: "string", nullable: true },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Feedback recorded", content: { "application/json": { schema: { type: "object", properties: { feedback_id: { type: "string" }, poll_id: { type: "string" }, recorded: { type: "boolean" } } } } } },
          "404": { description: "Poll not found" },
        },
      },
    },
    "/api/feedback/{pollId}": {
      get: {
        operationId: "getFeedback",
        summary: "Get poll feedback",
        description: "Returns all feedback entries for a poll with accuracy statistics.",
        tags: ["Analytics"],
        parameters: [{ name: "pollId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "Feedback summary and entries", content: { "application/json": { schema: { type: "object", properties: { poll_id: { type: "string" }, total_feedback: { type: "integer" }, correct: { type: "integer" }, incorrect: { type: "integer" }, accuracy_rate: { type: "number", nullable: true } } } } } },
        },
      },
    },
  },
  mount(app: Hono) {
    app.post("/api/feedback", requireAuth, async (c) => {
      const body = await c.req.json<{
        poll_id: string;
        outcome_correct?: boolean;
        confidence?: number;
        notes?: string;
      }>();

      if (!body.poll_id) {
        return c.json({ error: "poll_id is required" }, 400);
      }

      // Verify poll exists
      const [result] = await db.select({ id: epResults.id })
        .from(epResults)
        .where(eq(epResults.resultId, body.poll_id))
        .limit(1);

      if (!result) {
        return c.json({ error: "Poll not found" }, 404);
      }

      const userId = getAuth(c)?.specialistId ?? "";

      const [feedback] = await db.insert(pollFeedback).values({
        pollId: body.poll_id,
        userId,
        outcomeCorrect: body.outcome_correct ?? null,
        confidence: body.confidence != null ? String(body.confidence) : null,
        notes: body.notes || null,
      }).returning();

      return c.json({
        feedback_id: feedback.id,
        poll_id: body.poll_id,
        recorded: true,
      }, 201);
    });

    app.get("/api/feedback/:pollId", async (c) => {
      const pollId = c.req.param("pollId");

      const feedbacks = await db.select()
        .from(pollFeedback)
        .where(eq(pollFeedback.pollId, pollId));

      const total = feedbacks.length;
      const correct = feedbacks.filter((f) => f.outcomeCorrect === true).length;
      const incorrect = feedbacks.filter((f) => f.outcomeCorrect === false).length;

      return c.json({
        poll_id: pollId,
        total_feedback: total,
        correct,
        incorrect,
        unrated: total - correct - incorrect,
        accuracy_rate: total > 0 ? correct / total : null,
        feedbacks: feedbacks.map((f) => ({
          id: f.id,
          outcome_correct: f.outcomeCorrect,
          confidence: f.confidence,
          notes: f.notes,
          created_at: f.createdAt,
        })),
      });
    });
  },
};