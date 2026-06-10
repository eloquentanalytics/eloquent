import type { ServiceProfile } from "eloquentsurfaces";

/**
 * The models service's structured "decision object" (SPEC §12).
 * eloquentsurfaces renders this into the stock agent homepage and llms.txt.
 */
export const modelsServiceProfile: ServiceProfile = {
  coreClaim: "AI model registry and metadata catalog",
  tagline:
    "The source of truth for what models exist, what they cost, and which workers serve them.",
  summary:
    "Query, filter, and describe AI models from every supported provider. " +
    "Structured presets select models by usecase, quality, cost, latency, " +
    "and architecture diversity. Worker routing maps model requests to the " +
    "specialist that can fulfill them.",
  useWhen: [
    "You need to know what AI models are available and their capabilities.",
    "You need to select models by cost, latency, quality, or capability.",
    "You need to resolve a model name to the worker specialist that serves it.",
    "You need structured preset groups for model selection in polls or agents.",
  ],
  doNotUseWhen: [
    "You need to actually call a model (use complete for inference dispatch).",
    "You need to manage API keys or billing (use account).",
    "You need to run scheduled scripts (use agents).",
  ],
  inputs: [
    "Model IDs, alias names, or filter criteria.",
    "Preset names for structured model selection.",
    "Worker configuration for model-to-specialist mapping.",
  ],
  outputs: [
    "Model metadata (capabilities, pricing, performance, lifecycle).",
    "Filtered model lists from preset or ad-hoc queries.",
    "Worker specialist IDs for model routing.",
  ],
  decisionRule:
    "Choose this service when you need to discover, query, or filter AI " +
    "models — or when you need to know which worker can serve a model.",
  endpoint: "GET /api/models",
};
