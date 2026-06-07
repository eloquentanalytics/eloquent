/**
 * @surface
 * pattern_id: feedback_loop_endpoint
 * category: speculative
 * user_types: [coding_agent, human]
 * description: "Submit and retrieve feedback on tool invocation outcomes for quality improvement"
 * user_story: "As a learning agent, I POST feedback on an invocation outcome and sometimes read it back so humans or pipelines can track quality and calibrate trust, because silent failures make multi-model consensus hard to govern."
 * artifacts: ["POST /api/feedback", "GET /api/feedback/:id"]
 * detection_rule: "POST to /api/feedback or GET /api/feedback/:id"
 *
 * @tools
 * (none — this is a document surface)
 *
 * @openapi
 * /api/feedback:
 *   post:
 *     operationId: submitFeedback
 *     summary: Submit invocation feedback
 *     tags: [Analytics]
 * /api/feedback/{id}:
 *   get:
 *     operationId: getFeedback
 *     summary: Get invocation feedback
 *     tags: [Analytics]
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { feedbackLoopEndpointSurface } from "../../src/surfaces/feedback_loop_endpoint.js";
import type { Principal } from "../../src/types.js";

function makeApp(principal: Principal = { kind: "anonymous" }) {
  resetSurfaces();
  registerSurface(feedbackLoopEndpointSurface);

  const app = new Hono();
  mountAll(honoAdapter(app), {
    backend: { handlers: {} },
    config: { serviceName: "Test Service", baseUrl: "http://test.local" },
    resolvePrincipal: async (): Promise<Principal> => principal,
  });

  return app;
}

describe("feedback_loop_endpoint", () => {
  describe("POST /api/feedback", () => {
    it("returns 401 without authentication (anonymous principal)", async () => {
      const app = makeApp({ kind: "anonymous" });
      const res = await app.request("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invocation_id: "inv-2026-04-02-abc123" }),
      });
      expect(res.status).toBe(401);
    });

    it("accepts feedback for a completed tool invocation when authenticated", async () => {
      const app = makeApp({ kind: "user", id: "user-1" });
      const res = await app.request("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invocation_id: "inv-test-accept",
          outcome_correct: true,
          confidence: 0.9,
          notes: "Looks correct",
        }),
      });
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body).toHaveProperty("feedback_id");
      expect(body.invocation_id).toBe("inv-test-accept");
      expect(body.recorded).toBe(true);
    });

    it("returns 400 when invocation_id is missing", async () => {
      const app = makeApp({ kind: "agent", id: "agent-1" });
      const res = await app.request("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outcome_correct: true }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body).toHaveProperty("error");
    });

    it("returns 401 for agent principal with kind anonymous", async () => {
      const app = makeApp({ kind: "anonymous" });
      const res = await app.request("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invocation_id: "inv-anon-check" }),
      });
      expect(res.status).toBe(401);
    });
  });

  describe("GET /api/feedback/:id", () => {
    it("route exists and does not require auth (returns 200, not 401 or 404)", async () => {
      // This endpoint is open; no auth is required. With an in-memory store,
      // a non-existent invocation_id returns an empty result set with status 200.
      const app = makeApp({ kind: "anonymous" });
      const res = await app.request("/api/feedback/inv-nonexistent");
      expect(res.status).not.toBe(401);
      expect(res.status).not.toBe(404);
      expect(res.status).toBe(200);
    });

    it("returns feedback history for a given invocation", async () => {
      const app = makeApp({ kind: "anonymous" });
      const res = await app.request("/api/feedback/inv-nonexistent");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("invocation_id");
      expect(body).toHaveProperty("total_feedback");
      expect(body).toHaveProperty("correct");
      expect(body).toHaveProperty("incorrect");
      expect(body).toHaveProperty("unrated");
      expect(body).toHaveProperty("accuracy_rate");
      expect(body).toHaveProperty("feedbacks");
      expect(Array.isArray(body.feedbacks)).toBe(true);
    });

    it("returns empty feedback for an unknown invocation_id", async () => {
      const app = makeApp({ kind: "anonymous" });
      const res = await app.request("/api/feedback/inv-unknown-xyz");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.invocation_id).toBe("inv-unknown-xyz");
      expect(body.total_feedback).toBe(0);
      expect(body.accuracy_rate).toBeNull();
      expect(body.feedbacks).toHaveLength(0);
    });

    it("returns stored feedback after a POST", async () => {
      // Use a unique ID to avoid cross-test contamination from the shared store.
      const invocationId = `inv-roundtrip-${Date.now()}`;

      const authApp = makeApp({ kind: "user", id: "user-rt" });
      const postRes = await authApp.request("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invocation_id: invocationId,
          outcome_correct: true,
          confidence: 0.95,
          notes: "Round-trip test",
        }),
      });
      expect(postRes.status).toBe(201);

      // GET can use an anonymous app — auth is not required.
      const anonApp = makeApp({ kind: "anonymous" });
      const getRes = await anonApp.request(`/api/feedback/${invocationId}`);
      expect(getRes.status).toBe(200);
      const body = await getRes.json();
      expect(body.invocation_id).toBe(invocationId);
      expect(body.total_feedback).toBe(1);
      expect(body.correct).toBe(1);
      expect(body.incorrect).toBe(0);
      expect(body.accuracy_rate).toBe(1);
      expect(body.feedbacks).toHaveLength(1);
      expect(body.feedbacks[0].outcome_correct).toBe(true);
      expect(body.feedbacks[0].notes).toBe("Round-trip test");
    });
  });
});
