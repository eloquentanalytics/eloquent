import type { ChatCompletionRequest } from "../../../src/types.js";

export const searchToolsArrayWithReasoning: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Research and reason about climate change" }],
  tools: [{ type: "web_search" }],
  reasoning_effort: "high",
};

export const searchOptionsWithReasoning: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Analyze recent market trends" }],
  web_search_options: { search_context_size: "medium" },
  reasoning_effort: "high",
};

export const searchBothWithReasoning: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Quick search and think" }],
  tools: [{ type: "web_search" }],
  web_search_options: { search_context_size: "low" },
  reasoning_effort: "high",
};

export const allVariants = {
  searchToolsArrayWithReasoning,
  searchOptionsWithReasoning,
  searchBothWithReasoning,
} as const;
