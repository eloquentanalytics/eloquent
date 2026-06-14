import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { getPreset, DEFAULT_PRESET } from "../lib/dial/presets.js";

export const costAwareInvocationSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "cost_aware_invocation",
    category: "emerging",
    user_types: ["coding_agent"],
    description: "Cost and latency estimation endpoint that returns estimates without calling LLMs",
    user_story:
      "As a budget-aware agent, I call GET /api/poll/estimate before spending balance so I can compare presets and option counts, because I need cheap forecasts without invoking models.",
    artifacts: ["GET /api/poll/estimate"],
    detection_rule: "GET request to /api/poll/estimate with query parameters",
  },
  openapi: {
    "/api/poll/estimate": {
      get: {
        operationId: "getPollEstimate",
        summary: "Estimate poll cost and latency",
        description: "Returns cost and latency estimates for a poll without calling any LLMs. Use to preview costs before running.",
        tags: ["Invocation"],
        parameters: [
          { name: "preset", in: "query", schema: { type: "string" }, description: "Tag-based model preset (e.g. generalist, efficient, frontier_quality)" },
          { name: "options", in: "query", schema: { type: "integer", default: 2 }, description: "Number of options" },
          { name: "confidence_threshold", in: "query", schema: { type: "number" }, description: "Confidence threshold (0-1)" },
        ],
        responses: {
          "200": { description: "Cost and latency estimates", content: { "application/json": { schema: { type: "object" } } } },
          "400": { description: "Invalid preset" },
        },
      },
    },
  },
  mount(app: Hono) {
    app.get("/api/poll/estimate", async (c) => {
      const presetName = c.req.query("preset") || DEFAULT_PRESET;
      const numOptions = parseInt(c.req.query("options") || "2", 10);
      const confidenceThreshold = parseFloat(c.req.query("confidence_threshold") || "0.95");

      let preset;
      try {
        preset = await getPreset(presetName);
      } catch {
        return c.json({ error: "Invalid preset" }, 400);
      }

      const totalModels = preset.proposers.length;

      // Estimate based on typical early termination rates
      const avgInputTokens = 200;
      const avgOutputTokens = 50;
      const costPerModel = (avgInputTokens / 1000) * 0.003 + (avgOutputTokens / 1000) * 0.015;

      // Higher confidence = more models needed before early termination
      const earlyTerminationFactor = confidenceThreshold > 0.9 ? 0.5 : confidenceThreshold > 0.8 ? 0.4 : 0.3;
      const estimatedModels = Math.ceil(totalModels * earlyTerminationFactor);
      const maxModels = totalModels;

      // More options = harder to reach consensus = more models needed
      const optionMultiplier = 1 + (numOptions - 2) * 0.1;

      // Latency estimate scales with roster size
      const baseLatencyMs = Math.min(totalModels * 500, 15000);
      const maxLatencyMs = Math.min(totalModels * 1500, 45000);

      return c.json({
        preset: presetName,
        total_models_in_roster: totalModels,
        estimated_models_invoked: Math.min(Math.ceil(estimatedModels * optionMultiplier), totalModels),
        max_models_invoked: maxModels,
        estimated_cost_usd: Math.round(costPerModel * estimatedModels * optionMultiplier * 10000) / 10000,
        max_cost_usd: Math.round(costPerModel * maxModels * 10000) / 10000,
        estimated_latency_ms: baseLatencyMs,
        max_latency_ms: maxLatencyMs,
        service_fee_rate: 0.10,
        note: "Estimates are approximate. Actual costs depend on early termination, model availability, and response lengths.",
      });
    });
  },
};