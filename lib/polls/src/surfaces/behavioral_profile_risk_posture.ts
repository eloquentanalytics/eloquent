import { documentSurfaceRegistration } from "./_document_surface.js";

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

export const behavioralProfileRiskPostureSurface = documentSurfaceRegistration({
  metadata: {
    pattern_id: "behavioral_profile_risk_posture",
    category: "speculative",
    user_types: ["coding_agent"],
    description: "Named profiles (conservative, balanced, quick) mapping to preset+threshold+cost for simplified invocation",
    user_story:
      "As a planning agent, I GET /api/profiles to choose conservative, balanced, or quick bundles so I trade cost for accuracy without hand-tuning preset, threshold, and max_cost fields on every call.",
    artifacts: ["GET /api/profiles"],
    detection_rule: "GET request to /api/profiles or POST /api/poll with profile field",
  },
  path: "/api/profiles",
  // Previously served via c.json() with no explicit Cache-Control, so none is
  // emitted (cacheControl: null). The factory stamps `application/json`
  // (charset-less, matching Hono's c.json), and JSON.stringify of the same
  // object is byte-identical to the prior c.json output.
  contentType: "application/json",
  cacheControl: null,
  // Exact pre-migration paths map, passed verbatim (no factory synthesis) for
  // byte-parity with the prior /api/openapi.json fragment.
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
  body: () => ({
    profiles: Object.entries(PROFILES).map(([id, profile]) => ({
      id,
      ...profile,
    })),
    usage: "Include \"profile\": \"<profile_id>\" in your POST /api/poll request body. Profile values override preset, confidence_threshold, and max_cost_usd.",
  }),
});

export { PROFILES };
