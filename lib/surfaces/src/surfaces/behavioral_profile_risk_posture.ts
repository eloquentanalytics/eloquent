/**
 * behavioral_profile_risk_posture — Named invocation profiles mapping to
 * preset + confidence threshold + cost ceiling for simplified agent orchestration.
 *
 * Agents choose a profile ID (conservative, balanced, quick) instead of
 * hand-tuning three numeric fields on every call. The profiles encode
 * risk tolerance: conservative maximises accuracy at higher cost, quick
 * minimises cost at lower confidence, balanced sits in between.
 *
 * References:
 * (none — no normative standard; this is a speculative agent UX pattern)
 */

import type { SurfaceRegistration } from "../types.js";

const PROFILES: Record<string, {
  name: string;
  description: string;
  preset: string;
  confidence_threshold: number;
  max_cost_usd: number;
}> = {
  conservative: {
    name: "Conservative",
    description: "Maximum accuracy with frontier models. Higher cost but most reliable results.",
    preset: "frontier_generalist",
    confidence_threshold: 0.98,
    max_cost_usd: 2.0,
  },
  balanced: {
    name: "Balanced",
    description: "Good balance of cost, speed, and accuracy. Recommended for most use cases.",
    preset: "generalist",
    confidence_threshold: 0.95,
    max_cost_usd: 1.0,
  },
  quick: {
    name: "Quick",
    description: "Fast and cheap. Good for low-stakes decisions or rapid iteration.",
    preset: "efficient",
    confidence_threshold: 0.80,
    max_cost_usd: 0.25,
  },
};

export const behavioralProfileRiskPostureSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "behavioral_profile_risk_posture",
    category: "speculative",
    user_types: ["coding_agent"],
    description: "Named profiles (conservative, balanced, quick) mapping to preset+threshold+cost for simplified invocation",
    user_story:
      "As a planning agent, I GET /api/profiles to choose conservative, balanced, or quick bundles so I trade cost for accuracy without hand-tuning preset, threshold, and max_cost fields on every call.",
    artifacts: ["GET /api/profiles"],
    detection_rule: "GET request to /api/profiles",
  },
  openapi: {
    "/api/profiles": {
      get: {
        operationId: "getProfiles",
        summary: "List behavioral profiles",
        description: "Returns named profiles (conservative, balanced, quick) that map to preset+threshold+cost combinations for simplified invocation.",
        tags: ["Invocation"],
        responses: {
          "200": { description: "Available profiles", content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  },
  mount(router) {
    router.get("/api/profiles", (ctx) => {
      return ctx.json({
        profiles: Object.entries(PROFILES).map(([id, profile]) => ({
          id,
          ...profile,
        })),
        usage: "Include \"profile\": \"<profile_id>\" in your invocation request body. Profile values override preset, confidence_threshold, and max_cost_usd.",
      });
    });
  },
};

export { PROFILES };
