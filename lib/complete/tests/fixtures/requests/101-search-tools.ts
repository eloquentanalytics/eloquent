import type { ChatCompletionRequest } from "../../../src/types.js";

export const searchToolsArrayWithFunction: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Search the web and call a function" }],
  tools: [
    { type: "web_search" },
    {
      type: "function",
      function: {
        name: "summarize",
        description: "Summarize text",
        parameters: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
      },
    },
  ],
};

export const searchOptionsWithFunction: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Search and process" }],
  web_search_options: { search_context_size: "high" },
  tools: [
    {
      type: "function",
      function: {
        name: "extract_entities",
        description: "Extract named entities from text",
        parameters: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
      },
    },
  ],
};

export const searchBothWithMultipleFunctions: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Full search + tools" }],
  tools: [
    { type: "web_search" },
    {
      type: "function",
      function: {
        name: "analyze",
        description: "Analyze data",
        parameters: { type: "object", properties: { data: { type: "string" } } },
      },
    },
    {
      type: "function",
      function: {
        name: "store",
        description: "Store results",
        parameters: { type: "object", properties: { key: { type: "string" }, value: { type: "string" } } },
      },
    },
  ],
  web_search_options: { search_context_size: "medium" },
};

export const allVariants = {
  searchToolsArrayWithFunction,
  searchOptionsWithFunction,
  searchBothWithMultipleFunctions,
} as const;
