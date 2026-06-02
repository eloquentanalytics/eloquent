import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * Canonical OpenAI shape: a single `tool_calls` entry, content is null/empty,
 * `finish_reason: "tool_calls"`. This is the output expected from a native
 * OpenAI dispatch path; the response transformer should leave it unchanged.
 */
export const openaiToolCalls: ChatCompletionResponse = {
  id: "chatcmpl-native-openai-tool",
  object: "chat.completion",
  created: 1_710_000_000,
  model: "gpt-4.1-nano",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_abc123",
            type: "function",
            function: {
              name: "get_weather",
              arguments: '{"location":"London"}',
            },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
  usage: { prompt_tokens: 22, completion_tokens: 14, total_tokens: 36 },
};
