import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * Block contains only `name` — `arguments` field absent. The transformer
 * must default to "{}" so downstream callers can JSON.parse safely.
 */
export const toolMissingArgs: ChatCompletionResponse = {
  id: "chatcmpl-syn-tool-missing-args",
  object: "chat.completion",
  created: 1_700_000_004,
  model: "synthetic-test",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content:
          "Calling a no-arg tool. " +
          `<function_call>{"name": "get_time"}</function_call>`,
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
};
