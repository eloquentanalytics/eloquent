import type { ChatCompletionRequest } from "../../../src/types.js";

export const reasoningWithSingleTool: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Think hard and call a tool" }],
  reasoning_effort: "high",
  tools: [
    {
      type: "function",
      function: {
        name: "calculate",
        description: "Perform a calculation",
        parameters: {
          type: "object",
          properties: { expression: { type: "string" } },
          required: ["expression"],
        },
      },
    },
  ],
};

export const reasoningWithMultipleTools: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Reason and use tools" }],
  reasoning_effort: "high",
  tools: [
    {
      type: "function",
      function: {
        name: "search_db",
        description: "Search database",
        parameters: { type: "object", properties: { query: { type: "string" } } },
      },
    },
    {
      type: "function",
      function: {
        name: "format_output",
        description: "Format the output",
        parameters: { type: "object", properties: { data: { type: "string" }, format: { type: "string" } } },
      },
    },
  ],
  tool_choice: "auto",
};

export const reasoningWithRequiredTool: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Think and use required tool" }],
  reasoning_effort: "high",
  tools: [
    {
      type: "function",
      function: {
        name: "get_time",
        description: "Get current time",
        parameters: { type: "object", properties: {} },
      },
    },
  ],
  tool_choice: "required",
};

export const allVariants = {
  reasoningWithSingleTool,
  reasoningWithMultipleTools,
  reasoningWithRequiredTool,
} as const;
