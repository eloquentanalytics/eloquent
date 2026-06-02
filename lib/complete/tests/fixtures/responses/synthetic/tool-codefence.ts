import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * Function call wrapped in triple-backtick code fence. Extraction must still
 * succeed — the regex does not anchor to position.
 */
export const toolCodefence: ChatCompletionResponse = {
  id: "chatcmpl-syn-tool-codefence",
  object: "chat.completion",
  created: 1_700_000_003,
  model: "synthetic-test",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content:
          "Let me call the function:\n```\n" +
          `<function_call>{"name": "get_weather", "arguments": {"location": "Paris"}}</function_call>` +
          "\n```",
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 14, completion_tokens: 28, total_tokens: 42 },
};
