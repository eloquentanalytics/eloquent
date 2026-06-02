import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * Block with malformed JSON inside <function_call>. The transformer must
 * fall back to plain text — no tool_calls produced.
 */
export const toolMalformed: ChatCompletionResponse = {
  id: "chatcmpl-syn-tool-malformed",
  object: "chat.completion",
  created: 1_700_000_002,
  model: "synthetic-test",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content:
          "Trying to call a tool: " +
          `<function_call>{"name": "get_weather", "arguments": {location: "London"</function_call>` +
          " — unable to format the call properly.",
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 14, completion_tokens: 30, total_tokens: 44 },
};
