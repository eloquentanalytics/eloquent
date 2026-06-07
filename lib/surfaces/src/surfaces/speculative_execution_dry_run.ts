/**
 * speculative_execution_dry_run — Dry-run mode for POST /api/invoke/dry-run
 * that validates input and returns cost estimates without calling any backend
 * tools or LLMs.
 *
 * Agents POST to this endpoint to validate payloads and preview cost/latency
 * estimates before committing credits. The endpoint requires authentication:
 * anonymous principals receive 401. The response shape matches the real
 * invocation response so agents can switch to live execution without code
 * changes.
 *
 * Ported from eloquentpoll src/surfaces/speculative_execution_dry_run.ts.
 * Generalised from poll-specific field validation to generic invocation fields
 * (question, options, preset, confidence_threshold, max_cost_usd). Cost
 * estimation uses the same token-cost model as eloquentpoll but derives
 * total_models from collectTools() rather than a poll-specific preset lookup.
 *
 * References:
 * (none — no normative standard; this is a speculative agent UX pattern)
 */

import { collectTools } from "../registry.js";
import type { SurfaceRegistration } from "../types.js";

/** Average token cost per tool invocation: (200/1k)*$0.003 + (50/1k)*$0.015 */
const AVG_COST_PER_MODEL = (200 / 1000) * 0.003 + (50 / 1000) * 0.015;

export const speculativeExecutionDryRunSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "speculative_execution_dry_run",
    category: "speculative",
    user_types: ["coding_agent"],
    description:
      "Dry run mode for POST /api/invoke/dry-run that validates input and returns cost estimates without executing tools",
    user_story:
      "As a cautious agent, I POST /api/invoke/dry-run to validate payloads and see estimates so I do not burn credits on malformed invocations, because I want the same shape as real execution without model calls.",
    artifacts: ["POST /api/invoke/dry-run"],
    detection_rule: "POST to /api/invoke/dry-run",
  },
  openapi: {
    "/api/invoke/dry-run": {
      post: {
        operationId: "dryRunInvoke",
        summary: "Dry run invocation",
        description:
          "Validate invocation input and return cost estimates without executing. Requires authentication. Returns validation errors and estimates.",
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
          "200": {
            description: "Dry run result",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    dry_run: { type: "boolean" },
                    valid: { type: "boolean" },
                    errors: { type: "array", items: { type: "string" } },
                    estimates: { type: "object" },
                  },
                },
              },
            },
          },
          "401": { description: "Authentication required" },
        },
      },
    },
  },
  mount(router, { config: _config }) {
    router.post("/api/invoke/dry-run", async (ctx) => {
      // Require authentication — anonymous principals are rejected.
      if (ctx.principal.kind === "anonymous") {
        return ctx.json({ error: "Authentication required" }, 401);
      }

      const body = await ctx.jsonBody<{
        question?: string;
        options?: string[];
        preset?: string;
        confidence_threshold?: number;
        max_cost_usd?: number;
      }>();

      const errors: string[] = [];

      // Validate question.
      if (!body.question || typeof body.question !== "string" || body.question.trim() === "") {
        errors.push("question is required");
      }

      // Validate options.
      if (!body.options || !Array.isArray(body.options) || body.options.length < 2) {
        errors.push("options must be an array with at least 2 items");
      }

      // Validate confidence_threshold.
      if (body.confidence_threshold != null) {
        if (
          typeof body.confidence_threshold !== "number" ||
          body.confidence_threshold < 0 ||
          body.confidence_threshold > 1
        ) {
          errors.push("confidence_threshold must be a number between 0 and 1");
        }
      }

      // Validate max_cost_usd.
      if (body.max_cost_usd != null) {
        if (typeof body.max_cost_usd !== "number" || body.max_cost_usd <= 0) {
          errors.push("max_cost_usd must be a positive number");
        }
      }

      const presetName = body.preset ?? "generalist";
      const tools = collectTools();
      const totalModels = tools.length;

      const confidenceThreshold = body.confidence_threshold ?? 0.95;
      const earlyFactor = confidenceThreshold > 0.9 ? 0.5 : 0.4;
      const estimatedModels = Math.ceil(totalModels * earlyFactor);
      const baseLatencyMs = Math.min(totalModels * 500, 15000);

      return ctx.json({
        dry_run: true,
        valid: errors.length === 0,
        errors,
        estimates: {
          preset: presetName,
          total_models: totalModels,
          estimated_models_invoked: estimatedModels,
          estimated_cost_usd:
            Math.round(AVG_COST_PER_MODEL * estimatedModels * 10000) / 10000,
          max_cost_usd:
            Math.round(AVG_COST_PER_MODEL * totalModels * 10000) / 10000,
          estimated_latency_ms: baseLatencyMs,
        },
      });
    });
  },
};
