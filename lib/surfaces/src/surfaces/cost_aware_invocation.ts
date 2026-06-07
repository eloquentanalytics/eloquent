/**
 * cost_aware_invocation — Cost and latency estimation endpoint that returns
 * estimates for generic tool invocations without calling any LLMs or executing
 * any tools. Agents call this before spending balance to preview costs and
 * compare configurations.
 *
 * Derived from the eloquentpoll cost_aware_invocation surface; generalised
 * from poll-specific model roster counts to generic tool counts via
 * collectTools(). The estimation model is intentionally simple: token-based
 * per-tool cost with an early-termination factor and an option-count
 * multiplier carried over from the poll pattern.
 *
 * References:
 * (none — no normative standard; this is a speculative agent UX pattern)
 */

import { collectTools } from "../registry.js";
import type { SurfaceRegistration } from "../types.js";

/** Average token counts used for per-tool cost estimation. */
const AVG_INPUT_TOKENS = 200;
const AVG_OUTPUT_TOKENS = 50;

/** Per-tool cost in USD: (input_tokens/1k)*$0.003 + (output_tokens/1k)*$0.015 */
const COST_PER_TOOL =
  (AVG_INPUT_TOKENS / 1000) * 0.003 + (AVG_OUTPUT_TOKENS / 1000) * 0.015;

/** Platform service fee applied on top of raw model costs. */
const SERVICE_FEE_RATE = 0.1;

export const costAwareInvocationSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "cost_aware_invocation",
    category: "emerging",
    user_types: ["coding_agent"],
    description:
      "Cost and latency estimation endpoint that returns estimates without calling LLMs",
    user_story:
      "As a budget-aware agent, I call GET /api/invoke/estimate before spending balance so I can compare presets and option counts, because I need cheap forecasts without invoking models.",
    artifacts: ["GET /api/invoke/estimate"],
    detection_rule: "GET request to /api/invoke/estimate with query parameters",
  },
  openapi: {
    "/api/invoke/estimate": {
      get: {
        operationId: "getInvokeEstimate",
        summary: "Estimate tool invocation cost and latency",
        description:
          "Returns cost and latency estimates for a tool invocation without calling any LLMs. Use to preview costs before running.",
        tags: ["Invocation"],
        parameters: [
          {
            name: "preset",
            in: "query",
            schema: { type: "string" },
            description:
              "Tag-based model preset (e.g. generalist, efficient, frontier_quality)",
          },
          {
            name: "options",
            in: "query",
            schema: { type: "integer", default: 2 },
            description: "Number of options",
          },
          {
            name: "confidence_threshold",
            in: "query",
            schema: { type: "number" },
            description: "Confidence threshold (0-1)",
          },
        ],
        responses: {
          "200": {
            description: "Cost and latency estimates",
            content: { "application/json": { schema: { type: "object" } } },
          },
          "400": { description: "Invalid preset" },
        },
      },
    },
  },
  mount(router, { config: _config }) {
    router.get("/api/invoke/estimate", (ctx) => {
      const presetName = ctx.query("preset") ?? "generalist";
      const numOptions = parseInt(ctx.query("options") ?? "2", 10);
      const confidenceThreshold = parseFloat(
        ctx.query("confidence_threshold") ?? "0.95",
      );

      const tools = collectTools();
      const totalTools = tools.length;

      // Higher confidence requires more tools before early termination.
      const earlyTerminationFactor =
        confidenceThreshold > 0.9
          ? 0.5
          : confidenceThreshold > 0.8
            ? 0.4
            : 0.3;

      const estimatedTools = Math.ceil(totalTools * earlyTerminationFactor);

      // More options → harder to reach consensus → more tools needed.
      const optionMultiplier = 1 + (numOptions - 2) * 0.1;

      const estimatedToolsInvoked = Math.min(
        Math.ceil(estimatedTools * optionMultiplier),
        totalTools,
      );

      // Latency scales with available tool roster size.
      const baseLatencyMs = Math.min(totalTools * 500, 15000);
      const maxLatencyMs = Math.min(totalTools * 1500, 45000);

      return ctx.json({
        preset: presetName,
        total_tools_available: totalTools,
        estimated_tools_invoked: estimatedToolsInvoked,
        max_tools_invoked: totalTools,
        estimated_cost_usd:
          Math.round(
            COST_PER_TOOL * estimatedTools * optionMultiplier * 10000,
          ) / 10000,
        max_cost_usd:
          Math.round(COST_PER_TOOL * totalTools * 10000) / 10000,
        estimated_latency_ms: baseLatencyMs,
        max_latency_ms: maxLatencyMs,
        service_fee_rate: SERVICE_FEE_RATE,
        note: "Estimates are approximate. Actual costs depend on early termination, tool availability, and response lengths.",
      });
    });
  },
};
