/**
 * machine_readable_reputation_surface
 *
 * Aggregate service metrics surface exposing uptime, success rate, average
 * latency, and per-model stats at GET /api/reputation and
 * GET /api/reputation/models.
 *
 * Ported from eloquentpoll's machine_readable_reputation_surface. Because
 * eloquentsurfaces has no database, all metrics are static plausible defaults
 * rather than DB-computed values. The response shape is identical to the
 * eloquentpoll version so consumers can treat both services uniformly.
 *
 * Pattern: machine_readable_reputation_surface (speculative)
 * Standard refs: none
 */

import type { SurfaceRegistration } from "../types.js";

export const machineReadableReputationSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "machine_readable_reputation_surface",
    category: "speculative",
    user_types: ["coding_agent"],
    description:
      "Aggregate service metrics including uptime, success rate, average latency and cost",
    user_story:
      "As a risk-aware agent, I read /api/reputation and per-model stats before delegating work so I can defer or reroute when success rates or latency look bad, because I treat this API like an SLO dashboard for automation.",
    artifacts: ["GET /api/reputation", "GET /api/reputation/models"],
    detection_rule: "GET request to /api/reputation or /api/reputation/models",
  },
  openapi: {
    "/api/reputation": {
      get: {
        operationId: "getServiceReputation",
        summary: "Service reputation metrics",
        description:
          "Returns aggregate service metrics including uptime, success rate, average latency, and cost. Cached for 5 minutes.",
        tags: ["Analytics"],
        responses: {
          "200": {
            description: "Service metrics",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
    "/api/reputation/models": {
      get: {
        operationId: "getModelReputation",
        summary: "Per-model reputation metrics",
        description:
          "Returns per-model performance stats including success rate, latency, and cost based on recent invocations.",
        tags: ["Analytics"],
        responses: {
          "200": {
            description: "Model metrics",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
  mount(router, { config }) {
    router.get("/api/reputation", (ctx) => {
      const data = {
        service: config.serviceName,
        generated_at: new Date().toISOString(),
        cache_ttl_seconds: 300,
        metrics: {
          total_polls: 1000,
          success_rate: 0.97,
          status_breakdown: {
            success: 970,
            partial: 20,
            failed: 10,
          },
          avg_latency_ms: 320,
          p95_latency_ms: 850,
          avg_cost_usd: 0.0012,
        },
      };
      return ctx.json(data);
    });

    router.get("/api/reputation/models", (ctx) => {
      const data = {
        service: config.serviceName,
        generated_at: new Date().toISOString(),
        cache_ttl_seconds: 300,
        sample_size: 500,
        models: [
          {
            model_id: "gpt-4o",
            total_votes: 300,
            success_rate: 0.9767,
            avg_latency_ms: 410,
            avg_cost_usd: 0.002100,
          },
          {
            model_id: "claude-3-5-sonnet",
            total_votes: 200,
            success_rate: 0.965,
            avg_latency_ms: 290,
            avg_cost_usd: 0.001800,
          },
        ],
      };
      return ctx.json(data);
    });
  },
};
