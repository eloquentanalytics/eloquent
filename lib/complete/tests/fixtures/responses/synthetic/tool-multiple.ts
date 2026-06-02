import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * Two valid <function_call> blocks. The simplified-surface contract requires
 * the response transformer to return only the FIRST tool_calls entry.
 */
export const toolMultiple: ChatCompletionResponse = {
  id: "chatcmpl-syn-tool-multiple",
  object: "chat.completion",
  created: 1_700_000_001,
  model: "synthetic-test",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content:
          "First I will check flights, then hotels. " +
          `<function_call>{"name": "search_flights", "arguments": {"from": "LHR", "to": "JFK"}}</function_call>` +
          " then " +
          `<function_call>{"name": "search_hotels", "arguments": {"city": "New York"}}</function_call>`,
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 18, completion_tokens: 60, total_tokens: 78 },
};
