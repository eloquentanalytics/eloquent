import type { LiteLLMModelEntry } from "./types.js";
import type { ModelProfile } from "../types.js";

/** Model families where reasoning is required (not just supported). */
const REASONING_REQUIRED_PATTERNS = [
  /^o\d+-mini/,
  /^o\d+$/,
  /^o\d+-/,
  /deepseek-reasoner/,
];

function isReasoningRequired(entry: LiteLLMModelEntry): boolean {
  if (!entry.model_info.supports_reasoning) return false;

  const profile = entry.model_info.capability_profile_id;
  if (profile === "reasoning" || profile === "reasoning_only") return true;

  const family = entry.model_info.model_family_id ?? entry.model_name;
  return REASONING_REQUIRED_PATTERNS.some((p) => p.test(family));
}

export function toModelProfile(entry: LiteLLMModelEntry): ModelProfile {
  const native: ModelProfile["native"] = {};
  const required: ModelProfile["required"] = {};

  if (entry.model_info.supports_function_calling === true) {
    native.tools = true;
  }
  if (entry.model_info.supports_reasoning === true) {
    native.reasoning = true;
  }
  if (entry.model_info.supports_web_search === true) {
    native.search = true;
  }

  if (isReasoningRequired(entry)) {
    required.reasoning = true;
  }

  return {
    model_id: entry.model_name,
    provider_id:
      entry.model_info.publisher_id ??
      entry.model_info.litellm_provider ??
      "unknown",
    native,
    ...(Object.keys(required).length > 0 ? { required } : {}),
  };
}

export function buildProfiles(entries: LiteLLMModelEntry[]): ModelProfile[] {
  return entries
    .filter((e) => e.model_info.managed_by === "eloquent_registry")
    .map(toModelProfile);
}
