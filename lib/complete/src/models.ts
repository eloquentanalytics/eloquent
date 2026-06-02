import type { ModelProfile } from "./types.js";

export const llama3b: ModelProfile = {
  model_id: "openrouter/meta-llama/llama-3.2-3b-instruct",
  provider_id: "openrouter",
  native: {},
};

export const llama8bHuggingFace: ModelProfile = {
  model_id: "huggingface/meta-llama/Llama-3.1-8B-Instruct",
  provider_id: "huggingface",
  native: {},
};

export const gpt41nano: ModelProfile = {
  model_id: "gpt-4.1-nano",
  provider_id: "openai",
  native: { tools: true },
};

export const gpt41nanoOpenRouter: ModelProfile = {
  model_id: "openrouter/openai/gpt-4.1-nano",
  provider_id: "openrouter",
  native: { tools: true },
};

export const gpt4oMini: ModelProfile = {
  model_id: "gpt-4o-mini",
  provider_id: "openai",
  native: { tools: true },
};

export const o4mini: ModelProfile = {
  model_id: "o4-mini",
  provider_id: "openai",
  native: { reasoning: true, tools: true },
  required: { reasoning: true },
};

export const o4miniOpenRouter: ModelProfile = {
  model_id: "openrouter/openai/o4-mini",
  provider_id: "openrouter",
  native: { reasoning: true, tools: true },
  required: { reasoning: true },
};

export const claudeSonnet: ModelProfile = {
  model_id: "anthropic/claude-sonnet-4-6",
  provider_id: "anthropic",
  native: { tools: true, reasoning: true },
};

export const deepseekReasoner: ModelProfile = {
  model_id: "deepseek/deepseek-reasoner",
  provider_id: "deepseek",
  native: { reasoning: true },
};

export const perplexitySonarPro: ModelProfile = {
  model_id: "perplexity/sonar-pro",
  provider_id: "perplexity",
  native: { search: true },
  required: { tools: false },
};

export const geminiFlash: ModelProfile = {
  model_id: "gemini/gemini-2.5-flash",
  provider_id: "gemini",
  native: { tools: true, search: true },
};

export const defaultProfiles: ModelProfile[] = [
  llama3b,
  llama8bHuggingFace,
  gpt41nano,
  gpt41nanoOpenRouter,
  gpt4oMini,
  o4mini,
  o4miniOpenRouter,
  claudeSonnet,
  deepseekReasoner,
  perplexitySonarPro,
  geminiFlash,
];
