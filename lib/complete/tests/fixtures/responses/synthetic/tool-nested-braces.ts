import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * Arguments contain a nested object — verifies the regex's lazy match still
 * captures the closing brace correctly and the JSON round-trips intact.
 */
export const toolNestedBraces: ChatCompletionResponse = {
  id: "chatcmpl-syn-tool-nested-braces",
  object: "chat.completion",
  created: 1_700_000_005,
  model: "synthetic-test",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content:
          "Submitting structured args: " +
          `<function_call>{"name": "submit", "arguments": {"payload": {"items": [1, 2, 3], "meta": {"k": "v"}}}}</function_call>`,
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 16, completion_tokens: 40, total_tokens: 56 },
};
