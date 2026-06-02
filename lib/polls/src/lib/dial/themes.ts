import type { PresetProposer } from "./presets.js";

export interface ThemeValidationLimits {
  questionMaxLength: number;
  optionMaxLength: number;
  maxOptions: number;
}

export interface ThemeBilling {
  free: boolean;
  maxCostUsd: number;
}

export interface Theme {
  id: string;
  description: string;
  proposers: PresetProposer[];
  billing: ThemeBilling;
  validation: ThemeValidationLimits;
  defaultConfidenceThreshold: number;
}

const THEMES: Record<string, Theme> = {
  free: {
    id: "free",
    description: "Free tier using open-weight models via OpenRouter :free endpoints",
    // Synced from registry: tags=text_generation,free&config_key=base (19 models)
    // Same model set as free_search minus Gemma 4 (search-only in registry)
    proposers: [
      { specialistId: "gemma-3-12b-free", modelId: "openrouter/google/gemma-3-12b-it:free" },
      { specialistId: "gemma-3-27b-free", modelId: "openrouter/google/gemma-3-27b-it:free" },
      { specialistId: "gemma-3-4b-free", modelId: "openrouter/google/gemma-3-4b-it:free" },
      { specialistId: "gemma-3n-e4b-free", modelId: "openrouter/google/gemma-3n-e4b-it:free" },
      { specialistId: "llama-3.2-3b-free", modelId: "openrouter/meta-llama/llama-3.2-3b-instruct:free" },
      { specialistId: "llama-3.3-70b-free", modelId: "openrouter/meta-llama/llama-3.3-70b-instruct:free" },
      { specialistId: "minimax-m2.5-free", modelId: "openrouter/minimax/minimax-m2.5:free" },
      { specialistId: "hermes-3-405b-free", modelId: "openrouter/nousresearch/hermes-3-llama-3.1-405b:free" },
      { specialistId: "nemotron-3-nano-30b-free", modelId: "openrouter/nvidia/nemotron-3-nano-30b-a3b:free" },
      { specialistId: "nemotron-3-super-120b-free", modelId: "openrouter/nvidia/nemotron-3-super-120b-a12b:free" },
      { specialistId: "nemotron-nano-12b-free", modelId: "openrouter/nvidia/nemotron-nano-12b-v2-vl:free" },
      { specialistId: "nemotron-nano-9b-free", modelId: "openrouter/nvidia/nemotron-nano-9b-v2:free" },
      { specialistId: "gpt-oss-120b-free", modelId: "openrouter/openai/gpt-oss-120b:free" },
      { specialistId: "gpt-oss-20b-free", modelId: "openrouter/openai/gpt-oss-20b:free" },
      { specialistId: "elephant-alpha-free", modelId: "openrouter/openrouter/elephant-alpha" },
      { specialistId: "free-router-free", modelId: "openrouter/openrouter/free" },
      { specialistId: "qwen3-coder-free", modelId: "openrouter/qwen/qwen3-coder:free" },
      { specialistId: "qwen3-next-80b-free", modelId: "openrouter/qwen/qwen3-next-80b-a3b-instruct:free" },
      { specialistId: "glm-4.5-air-free", modelId: "openrouter/z-ai/glm-4.5-air:free" },
    ],
    billing: { free: true, maxCostUsd: 0 },
    validation: { questionMaxLength: 1000, optionMaxLength: 50, maxOptions: 5 },
    defaultConfidenceThreshold: 0.80,
  },
  // Dynamic proposers: fetchFreeVariantProposers("search+tools") in src/lib/dial/registry.ts
  free_search: {
    id: "free_search",
    description: "Free search-augmented models via OpenRouter :free endpoints with web_search_options + tool use",
    proposers: [
      { specialistId: "gemma-3-12b-search", modelId: "openrouter/google/gemma-3-12b-it:free" },
      { specialistId: "gemma-3-27b-search", modelId: "openrouter/google/gemma-3-27b-it:free" },
      { specialistId: "gemma-3-4b-search", modelId: "openrouter/google/gemma-3-4b-it:free" },
      { specialistId: "gemma-3n-e4b-search", modelId: "openrouter/google/gemma-3n-e4b-it:free" },
      { specialistId: "gemma-4-26b-a4b-search", modelId: "openrouter/google/gemma-4-26b-a4b-it:free" },
      { specialistId: "gemma-4-31b-search", modelId: "openrouter/google/gemma-4-31b-it:free" },
      { specialistId: "llama-3.2-3b-search", modelId: "openrouter/meta-llama/llama-3.2-3b-instruct:free" },
      { specialistId: "llama-3.3-70b-search", modelId: "openrouter/meta-llama/llama-3.3-70b-instruct:free" },
      { specialistId: "minimax-m2.5-search", modelId: "openrouter/minimax/minimax-m2.5:free" },
      { specialistId: "hermes-3-405b-search", modelId: "openrouter/nousresearch/hermes-3-llama-3.1-405b:free" },
      { specialistId: "nemotron-3-nano-30b-search", modelId: "openrouter/nvidia/nemotron-3-nano-30b-a3b:free" },
      { specialistId: "nemotron-3-super-120b-search", modelId: "openrouter/nvidia/nemotron-3-super-120b-a12b:free" },
      { specialistId: "nemotron-nano-12b-search", modelId: "openrouter/nvidia/nemotron-nano-12b-v2-vl:free" },
      { specialistId: "nemotron-nano-9b-search", modelId: "openrouter/nvidia/nemotron-nano-9b-v2:free" },
      { specialistId: "gpt-oss-120b-search", modelId: "openrouter/openai/gpt-oss-120b:free" },
      { specialistId: "gpt-oss-20b-search", modelId: "openrouter/openai/gpt-oss-20b:free" },
      { specialistId: "elephant-alpha-search", modelId: "openrouter/openrouter/elephant-alpha" },
      { specialistId: "free-router-search", modelId: "openrouter/openrouter/free" },
      { specialistId: "qwen3-coder-search", modelId: "openrouter/qwen/qwen3-coder:free" },
      { specialistId: "qwen3-next-80b-search", modelId: "openrouter/qwen/qwen3-next-80b-a3b-instruct:free" },
      { specialistId: "glm-4.5-air-search", modelId: "openrouter/z-ai/glm-4.5-air:free" },
    ],
    billing: { free: true, maxCostUsd: 0 },
    validation: { questionMaxLength: 1000, optionMaxLength: 50, maxOptions: 5 },
    defaultConfidenceThreshold: 0.80,
  },
  search: {
    id: "search",
    description: "Search-augmented models for fact-based questions (auth required)",
    proposers: [
      { specialistId: "sonar-pro", modelId: "openrouter/perplexity/sonar-pro" },
      { specialistId: "sonar", modelId: "openrouter/perplexity/sonar" },
      { specialistId: "gpt-4o-search", modelId: "openrouter/openai/gpt-4o-search-preview" },
      { specialistId: "gemini-2-flash", modelId: "openrouter/google/gemini-2.0-flash-001" },
      { specialistId: "command-r-plus", modelId: "openrouter/cohere/command-r-plus-08-2024" },
    ],
    billing: { free: false, maxCostUsd: 0.50 },
    validation: { questionMaxLength: 100_000, optionMaxLength: 200, maxOptions: 10 },
    defaultConfidenceThreshold: 0.85,
  },
};

export function getTheme(name: string): Theme {
  const theme = THEMES[name];
  if (!theme) {
    throw new Error(`Unknown theme: ${name}. Available: ${Object.keys(THEMES).join(", ")}`);
  }
  return theme;
}

export function listThemeIds(): string[] {
  return Object.keys(THEMES);
}
