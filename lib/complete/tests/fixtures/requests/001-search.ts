import type { ChatCompletionRequest } from "../../../src/types.js";

export const searchViaToolsArray: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "What happened today?" }],
  tools: [{ type: "web_search" }],
};

export const searchViaWebSearchOptions: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Latest news on AI" }],
  web_search_options: { search_context_size: "medium" },
};

export const searchViaBoth: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Search the web for recent events" }],
  tools: [{ type: "web_search", search_context_size: "high" }],
  web_search_options: { search_context_size: "high" },
};

export const allVariants = {
  searchViaToolsArray,
  searchViaWebSearchOptions,
  searchViaBoth,
} as const;
