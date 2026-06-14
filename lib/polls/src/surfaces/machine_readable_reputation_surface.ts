import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { db, epResults } from "../db.js";
import { sql } from "drizzle-orm";

interface CachedReputation {
  data: unknown;
  expiresAt: number;
}

let reputationCache: CachedReputation | null = null;
let modelReputationCache: CachedReputation | null = null;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export const machineReadableReputationSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "machine_readable_reputation_surface",
    category: "speculative",
    user_types: ["coding_agent"],
    description: "Aggregate service metrics including uptime, success rate, average latency and cost",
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
        description: "Returns aggregate service metrics including uptime, success rate, average latency, and cost. Cached for 5 minutes.",
        tags: ["Analytics"],
        responses: {
          "200": { description: "Service metrics", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
    "/api/reputation/models": {
      get: {
        operationId: "getModelReputation",
        summary: "Per-model reputation metrics",
        description: "Returns per-model performance stats including success rate, latency, and cost based on recent polls.",
        tags: ["Analytics"],
        responses: {
          "200": { description: "Model metrics", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/api/reputation", async (c) => {
      const now = Date.now();
      if (reputationCache && reputationCache.expiresAt > now) {
        return c.json(reputationCache.data);
      }

      const stats = await db.select({
        total_polls: sql<number>`count(*)`.as("total_polls"),
        success_count: sql<number>`count(*) filter (where ${epResults.status} = 'success')`.as("success_count"),
        partial_count: sql<number>`count(*) filter (where ${epResults.status} = 'partial')`.as("partial_count"),
        failed_count: sql<number>`count(*) filter (where ${epResults.status} = 'failed')`.as("failed_count"),
        avg_latency_ms: sql<number>`avg(${epResults.totalMs})`.as("avg_latency_ms"),
        avg_cost_usd: sql<number>`avg(${epResults.totalCostUsd}::numeric)`.as("avg_cost_usd"),
        p95_latency_ms: sql<number>`percentile_cont(0.95) within group (order by ${epResults.totalMs})`.as("p95_latency_ms"),
      }).from(epResults);

      const row = stats[0];
      const total = Number(row?.total_polls || 0);
      const successCount = Number(row?.success_count || 0);

      const data = {
        service: "eloquent-poll",
        generated_at: new Date().toISOString(),
        cache_ttl_seconds: 300,
        metrics: {
          total_polls: total,
          success_rate: total > 0 ? Math.round((successCount / total) * 10000) / 10000 : null,
          status_breakdown: {
            success: Number(row?.success_count || 0),
            partial: Number(row?.partial_count || 0),
            failed: Number(row?.failed_count || 0),
          },
          avg_latency_ms: row?.avg_latency_ms ? Math.round(Number(row.avg_latency_ms)) : null,
          p95_latency_ms: row?.p95_latency_ms ? Math.round(Number(row.p95_latency_ms)) : null,
          avg_cost_usd: row?.avg_cost_usd ? Math.round(Number(row.avg_cost_usd) * 10000) / 10000 : null,
        },
      };

      reputationCache = { data, expiresAt: now + CACHE_TTL_MS };
      return c.json(data);
    });

    app.get("/api/reputation/models", async (c) => {
      const now = Date.now();
      if (modelReputationCache && modelReputationCache.expiresAt > now) {
        return c.json(modelReputationCache.data);
      }

      // Query recent results to aggregate per-model stats from votes JSONB
      const recent = await db.select({
        votes: epResults.votes,
      }).from(epResults).limit(500);

      const modelStats = new Map<string, { total: number; success: number; totalLatency: number; totalCost: number }>();

      for (const row of recent) {
        const votes = row.votes as Array<{ model_id: string; success: boolean; latency_ms: number; estimated_cost: number }>;
        if (!Array.isArray(votes)) continue;
        for (const vote of votes) {
          const stat = modelStats.get(vote.model_id) || { total: 0, success: 0, totalLatency: 0, totalCost: 0 };
          stat.total++;
          if (vote.success) stat.success++;
          stat.totalLatency += vote.latency_ms || 0;
          stat.totalCost += vote.estimated_cost || 0;
          modelStats.set(vote.model_id, stat);
        }
      }

      const models = Array.from(modelStats.entries()).map(([model_id, stat]) => ({
        model_id,
        total_votes: stat.total,
        success_rate: stat.total > 0 ? Math.round((stat.success / stat.total) * 10000) / 10000 : 0,
        avg_latency_ms: stat.total > 0 ? Math.round(stat.totalLatency / stat.total) : 0,
        avg_cost_usd: stat.total > 0 ? Math.round((stat.totalCost / stat.total) * 1000000) / 1000000 : 0,
      })).sort((a, b) => b.total_votes - a.total_votes);

      const data = {
        service: "eloquent-poll",
        generated_at: new Date().toISOString(),
        cache_ttl_seconds: 300,
        sample_size: recent.length,
        models,
      };

      modelReputationCache = { data, expiresAt: now + CACHE_TTL_MS };
      return c.json(data);
    });
  },
};