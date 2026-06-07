/**
 * @surface
 * pattern_id: speculative_execution_dry_run
 * category: speculative
 * user_types: [coding_agent]
 * description: "Dry run mode for POST /api/invoke/dry-run that validates input and returns cost estimates without executing tools"
 * user_story: "As a cautious agent, I POST /api/invoke/dry-run to validate payloads and see estimates so I do not burn credits on malformed invocations, because I want the same shape as real execution without model calls."
 * artifacts: ["POST /api/invoke/dry-run"]
 * detection_rule: "POST to /api/invoke/dry-run"
 *
 * @tools
 * (none — this is a validation/estimation surface, no backend tools are invoked)
 *
 * @openapi
 * /api/invoke/dry-run:
 *   post:
 *     operationId: dryRunInvoke
 *     summary: Dry run invocation
 *     tags: [Invocation]
 *     security: [{bearerApiKey: []}]
 *
 * Reference: eloquentpoll tests/unit/surfaces/speculative-execution-dry-run.test.ts
 * Adapted for eloquentsurfaces: manual registration pattern, path changed from
 * /api/poll/dry-run to /api/invoke/dry-run, anonymous principal returns 401.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { defaultSink } from "../../src/telemetry.js";
import { createReferenceBackend } from "../../src/reference/backend.js";
import { edgeErrorHandler } from "../../src/reference/errors.js";
import { speculativeExecutionDryRunSurface } from "../../src/surfaces/speculative_execution_dry_run.js";
import type { Principal } from "../../src/types.js";

function makeApp(principalOverride?: Principal) {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(speculativeExecutionDryRunSurface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    telemetry: defaultSink,
    resolvePrincipal: async (): Promise<Principal> =>
      principalOverride ?? { kind: "anonymous" },
  });

  return app;
}

describe("speculative_execution_dry_run", () => {
  describe("POST /api/invoke/dry-run", () => {
    it("returns 401 without auth", async () => {
      const app = makeApp();
      const res = await app.request("/api/invoke/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which database is better for analytics?",
          options: ["ClickHouse", "BigQuery"],
        }),
      });
      expect(res.status).toBe(401);
    });

    it("returns 200 with dry_run=true when authenticated", async () => {
      const app = makeApp({ kind: "user", id: "test-user" });
      const res = await app.request("/api/invoke/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which database is better for analytics?",
          options: ["ClickHouse", "BigQuery"],
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.dry_run).toBe(true);
    });

    it("returns valid=true for well-formed input", async () => {
      const app = makeApp({ kind: "user", id: "test-user" });
      const res = await app.request("/api/invoke/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which runtime is fastest?",
          options: ["Node.js", "Deno", "Bun"],
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.valid).toBe(true);
      expect(body.errors).toHaveLength(0);
    });

    it("returns valid=false and errors for missing question", async () => {
      const app = makeApp({ kind: "user", id: "test-user" });
      const res = await app.request("/api/invoke/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          options: ["ClickHouse", "BigQuery"],
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.valid).toBe(false);
      expect(body.errors.length).toBeGreaterThan(0);
    });

    it("returns valid=false and errors for fewer than 2 options", async () => {
      const app = makeApp({ kind: "user", id: "test-user" });
      const res = await app.request("/api/invoke/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which is better?",
          options: ["Only one"],
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.valid).toBe(false);
      expect(body.errors.length).toBeGreaterThan(0);
    });

    it("includes estimates with required fields", async () => {
      const app = makeApp({ kind: "user", id: "test-user" });
      const res = await app.request("/api/invoke/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which database is better for analytics?",
          options: ["ClickHouse", "BigQuery"],
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty("estimates");
      expect(body.estimates).toHaveProperty("preset");
      expect(body.estimates).toHaveProperty("total_models");
      expect(body.estimates).toHaveProperty("estimated_models_invoked");
      expect(body.estimates).toHaveProperty("estimated_cost_usd");
      expect(body.estimates).toHaveProperty("max_cost_usd");
      expect(body.estimates).toHaveProperty("estimated_latency_ms");
    });

    it("respects the preset field in estimates", async () => {
      const app = makeApp({ kind: "user", id: "test-user" });
      const res = await app.request("/api/invoke/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which is faster?",
          options: ["A", "B"],
          preset: "efficient",
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.estimates.preset).toBe("efficient");
    });

    it("validates confidence_threshold must be between 0 and 1", async () => {
      const app = makeApp({ kind: "user", id: "test-user" });
      const res = await app.request("/api/invoke/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which is better?",
          options: ["A", "B"],
          confidence_threshold: 1.5,
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.valid).toBe(false);
      expect(body.errors.some((e: string) => e.includes("confidence_threshold"))).toBe(true);
    });

    it("validates max_cost_usd must be positive", async () => {
      const app = makeApp({ kind: "user", id: "test-user" });
      const res = await app.request("/api/invoke/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Which is better?",
          options: ["A", "B"],
          max_cost_usd: -1,
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.valid).toBe(false);
      expect(body.errors.some((e: string) => e.includes("max_cost_usd"))).toBe(true);
    });
  });
});
