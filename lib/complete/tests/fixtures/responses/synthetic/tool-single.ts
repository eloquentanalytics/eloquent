import type { ChatCompletionResponse } from "../../../../src/types.js";

/** Plain prose around exactly one well-formed <function_call> block. */
export const toolSingle: ChatCompletionResponse = {
  id: "chatcmpl-syn-tool-single",
  object: "chat.completion",
  created: 1_700_000_000,
  model: "synthetic-test",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content:
          "Sure, let me check the weather for you. " +
          `<function_call>{"name": "get_weather", "arguments": {"location": "London"}}</function_call>`,
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 12, completion_tokens: 25, total_tokens: 37 },
};
