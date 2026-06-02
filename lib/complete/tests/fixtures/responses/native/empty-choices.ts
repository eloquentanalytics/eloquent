/**
 * Canned upstream response with empty choices array.
 *
 * Derived from 77 production failures across 16 OpenRouter free-tier models.
 * When OpenRouter free endpoints are overloaded or rate-limited at the
 * provider level, they return a structurally valid response with
 * `choices: []`, which LiteLLM surfaces as "LLM returned no choices".
 *
 * The service currently passes this through without validation — the
 * response is structurally valid JSON but semantically useless to callers.
 *
 * Affected models: exclusively openrouter/*:free (gemma, llama, nemotron,
 * qwen, minimax, glm, etc.)
 */
export const emptyChoices = {
  id: "chatcmpl-empty-001",
  object: "chat.completion",
  created: 1714300000,
  model: "openrouter/google/gemma-3-27b-it:free",
  choices: [],
  usage: { prompt_tokens: 50, completion_tokens: 0, total_tokens: 50 },
};
