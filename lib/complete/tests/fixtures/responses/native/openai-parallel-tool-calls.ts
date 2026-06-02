import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * Two parallel `tool_calls` from OpenAI. The simplified-surface contract
 * (G8) requires the response transformer to collapse this to the first one
 * even on the native path.
 */
export const openaiParallelToolCalls: ChatCompletionResponse = {
  id: "chatcmpl-native-openai-parallel",
  object: "chat.completion",
  created: 1_710_000_001,
  model: "gpt-4.1-nano",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_first",
            type: "function",
            function: {
              name: "search_flights",
              arguments: '{"from":"LHR","to":"JFK"}',
            },
          },
          {
            id: "call_second",
            type: "function",
            function: {
              name: "search_hotels",
              arguments: '{"city":"New York"}',
            },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
  usage: { prompt_tokens: 35, completion_tokens: 28, total_tokens: 63 },
};
