import type { Hono } from "hono";
import type { HonoSurfaceRegistration } from "./registry.js";
import { optionalAuth } from "../middleware/auth.js";
import { getPreset, DEFAULT_PRESET } from "../lib/dial/presets.js";
import { collectPollInputErrors } from "../lib/poll-validation.js";

export const speculativeExecutionDryRunSurface: HonoSurfaceRegistration = {
  metadata: {
    pattern_id: "speculative_execution_dry_run",
    category: "speculative",
    user_types: ["coding_agent"],
    description: "Dry run mode for POST /api/poll that validates input and returns cost estimates without calling LLMs",
    user_story:
      "As a cautious agent, I POST /api/poll/dry-run to validate payloads and see estimates so I do not burn credits on malformed polls, because I want the same shape as real execution without model calls.",
    artifacts: ["POST /api/poll with dry_run=true"],
    detection_rule: "POST to /api/poll with dry_run:true in request body",
  },
  openapi: {
    "/api/poll/dry-run": {
      post: {
        operationId: "dryRunPoll",
        summary: "Dry run poll",
        description: "Validate poll input and return cost estimates without executing. Returns validation errors and estimates.",
        tags: ["Invocation"],
        security: [{ bearerApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  question: { type: "string" },
                  options: { type: "array", items: { type: "string" } },
                  preset: { type: "string" },
                  confidence_threshold: { type: "number" },
                  max_cost_usd: { type: "number" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Dry run result", content: { "application/json": { schema: { type: "object", properties: { dry_run: { type: "boolean" }, valid: { type: "boolean" }, errors: { type: "array", items: { type: "string" } }, estimates: { type: "object" } } } } } },
        },
      },
    },
  },
  mount(app: Hono) {
    app.post("/api/poll/dry-run", optionalAuth, async (c) => {
      const body = await c.req.json<{
        question?: string;
        options?: string[];
        poll_type?: string;
        preset?: string;
        confidence_threshold?: number;
        max_cost_usd?: number;
      }>();

      const errors: string[] = [...collectPollInputErrors(body)];

      if (body.poll_type && body.poll_type !== "fptp") {
        errors.push("poll_type must be \"fptp\"");
      }

      if (body.confidence_threshold != null) {
        if (typeof body.confidence_threshold !== "number" || body.confidence_threshold < 0 || body.confidence_threshold > 1) {
          errors.push("confidence_threshold must be a number between 0 and 1");
        }
      }

      if (body.max_cost_usd != null) {
        if (typeof body.max_cost_usd !== "number" || body.max_cost_usd <= 0) {
          errors.push("max_cost_usd must be a positive number");
        }
      }

      const presetName = body.preset || DEFAULT_PRESET;
      let totalModels = 0;
      try {
        const preset = await getPreset(presetName);
        totalModels = preset.proposers.length;
      } catch {
        errors.push(`Invalid preset: ${presetName}`);
      }

      const confidenceThreshold = body.confidence_threshold ?? 0.95;
      const avgCostPerModel = 0.003 * 0.2 + 0.015 * 0.05;
      const earlyFactor = confidenceThreshold > 0.9 ? 0.5 : 0.4;
      const estimatedModels = Math.ceil(totalModels * earlyFactor);
      const baseLatencyMs = Math.min(totalModels * 500, 15000);

      return c.json({
        dry_run: true,
        valid: errors.length === 0,
        errors,
        estimates: {
          preset: presetName,
          total_models: totalModels,
          estimated_models_invoked: estimatedModels,
          estimated_cost_usd: Math.round(avgCostPerModel * estimatedModels * 10000) / 10000,
          max_cost_usd: Math.round(avgCostPerModel * totalModels * 10000) / 10000,
          estimated_latency_ms: baseLatencyMs,
        },
      });
    });
  },
};