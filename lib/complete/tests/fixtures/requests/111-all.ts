import type { ChatCompletionRequest } from "../../../src/types.js";

export const allViaToolsArraySingleFunction: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Search, think, and call a function" }],
  tools: [
    { type: "web_search" },
    {
      type: "function",
      function: {
        name: "process",
        description: "Process data",
        parameters: {
          type: "object",
          properties: { input: { type: "string" } },
          required: ["input"],
        },
      },
    },
  ],
  reasoning_effort: "high",
};

export const allViaOptionsMultipleFunctions: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Search, reason, multiple tools" }],
  web_search_options: { search_context_size: "low" },
  reasoning_effort: "high",
  tools: [
    {
      type: "function",
      function: {
        name: "fetch_data",
        description: "Fetch data from source",
        parameters: { type: "object", properties: { url: { type: "string" } } },
      },
    },
    {
      type: "function",
      function: {
        name: "transform",
        description: "Transform data",
        parameters: { type: "object", properties: { data: { type: "string" }, format: { type: "string" } } },
      },
    },
  ],
};

export const allViaBothRequiredTool: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Full combo with required tool" }],
  tools: [
    { type: "web_search", search_context_size: "medium" },
    {
      type: "function",
      function: {
        name: "execute",
        description: "Execute command",
        parameters: { type: "object", properties: { cmd: { type: "string" } }, required: ["cmd"] },
      },
    },
  ],
  web_search_options: { search_context_size: "medium" },
  reasoning_effort: "high",
  tool_choice: "required",
};

export const allVariants = {
  allViaToolsArraySingleFunction,
  allViaOptionsMultipleFunctions,
  allViaBothRequiredTool,
} as const;
