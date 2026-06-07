/**
 * @surface
 * pattern_id: streaming_status_partial_progress
 * category: emerging
 * user_types: [coding_agent, browser_agent]
 * description: "SSE endpoint for real-time partial progress events during long-running tool invocation"
 * user_story: "As an interactive agent, I open the SSE stream on POST /api/invoke/stream so I can surface partial progress to a user or supervisor while the tool runs, because blocking until completion feels unresponsive for long invocations."
 * artifacts: ["POST /api/invoke/stream"]
 * detection_rule: "POST request to /api/invoke/stream with Accept: text/event-stream"
 *
 * @tools
 * (none — auth gate is the main testable behavior in this reference implementation)
 *
 * @openapi
 * /api/invoke/stream:
 *   post:
 *     operationId: invokeStream
 *     summary: Invoke a tool with streaming progress (SSE)
 *     tags: [Async Invocation]
 *     security: [{bearerApiKey: []}]
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/backend.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { streamingStatusPartialProgressSurface } from "../../src/surfaces/streaming_status_partial_progress.js";
import type { Principal } from "../../src/types.js";

function makeApp(resolvePrincipal?: () => Promise<Principal>) {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(streamingStatusPartialProgressSurface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    telemetry: defaultSink,
    resolvePrincipal: resolvePrincipal ?? (async (): Promise<Principal> => ({ kind: "anonymous" })),
  });

  return app;
}

describe("streaming_status_partial_progress", () => {
  describe("POST /api/invoke/stream", () => {
    it("returns 401 without authentication", async () => {
      const app = makeApp();
      const res = await app.request("/api/invoke/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tool: "poll_question", args: { question: "Which language?", options: ["Python", "TypeScript"] } }),
      });
      expect(res.status).toBe(401);
    });

    it("returns 400 when tool is missing", async () => {
      const app = makeApp(async (): Promise<Principal> => ({ kind: "user", id: "user-1" }));
      const res = await app.request("/api/invoke/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ args: {} }),
      });
      expect(res.status).toBe(400);
    });

    it("returns SSE stream for authenticated request", async () => {
      const app = makeApp(async (): Promise<Principal> => ({ kind: "user", id: "user-1" }));
      const res = await app.request("/api/invoke/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tool: "poll_question", args: {} }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
    });
  });
});
