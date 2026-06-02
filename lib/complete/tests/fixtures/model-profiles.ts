import type { ModelProfile } from "../../src/types.js";

// --- Basic capability profiles (no constraints, all optional) ---

export const bareModel: ModelProfile = {
  model_id: "bare-model",
  provider_id: "test",
  native: {},
};

export const fullModel: ModelProfile = {
  model_id: "full-model",
  provider_id: "test",
  native: { search: true, reasoning: true, tools: true },
};

export const toolsOnly: ModelProfile = {
  model_id: "tools-only",
  provider_id: "test",
  native: { tools: true },
};

export const reasoningTools: ModelProfile = {
  model_id: "reasoning-tools",
  provider_id: "test",
  native: { reasoning: true, tools: true },
};

/** `search` must be true, reasoning+tools are optional */
export const searchAlways: ModelProfile = {
  model_id: "search-always",
  provider_id: "test",
  native: { search: true },
  required: { search: true },
};

// --- Required constraint profiles ---

/** o1-style: `reasoning` must be true, search+tools are optional */
export const reasoningRequired: ModelProfile = {
  model_id: "reasoning-required",
  provider_id: "test",
  native: { reasoning: true, tools: true },
  required: { reasoning: true },
};

/** `tools` must be true, search+reasoning are optional */
export const toolsRequired: ModelProfile = {
  model_id: "tools-required",
  provider_id: "test",
  native: { tools: true },
  required: { tools: true },
};

// --- Deny constraint profiles ---

/** `search` must be false, reasoning+tools are optional */
export const searchMustBeOff: ModelProfile = {
  model_id: "search-must-be-off",
  provider_id: "test",
  native: { reasoning: true, tools: true },
  required: { search: false },
};

/** `reasoning` must be false, search+tools are optional */
export const reasoningMustBeOff: ModelProfile = {
  model_id: "reasoning-must-be-off",
  provider_id: "test",
  native: { search: true, tools: true },
  required: { reasoning: false },
};

// --- Combined constraint profiles ---

/** `reasoning` must be true, `search` must be false, tools are optional */
export const reasoningRequiredSearchOff: ModelProfile = {
  model_id: "reasoning-required-search-off",
  provider_id: "test",
  native: { reasoning: true, tools: true },
  required: { reasoning: true, search: false },
};

export const allProfiles = [
  bareModel,
  fullModel,
  toolsOnly,
  reasoningTools,
  searchAlways,
  reasoningRequired,
  toolsRequired,
  searchMustBeOff,
  reasoningMustBeOff,
  reasoningRequiredSearchOff,
] as const;
