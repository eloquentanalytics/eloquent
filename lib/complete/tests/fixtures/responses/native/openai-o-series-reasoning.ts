import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * o-series style: usage exposes `reasoning_tokens`. The response transformer
 * does not currently extract or normalize reasoning surface — pass-through.
 */
export interface UsageWithReasoning {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  completion_tokens_details?: { reasoning_tokens: number };
}

export const openaiOSeriesReasoning: ChatCompletionResponse & {
  usage: UsageWithReasoning;
} = {
  id: "chatcmpl-native-openai-o-series",
  object: "chat.completion",
  created: 1_710_000_002,
  model: "o4-mini",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: "After thinking, the answer is 7.",
      },
      finish_reason: "stop",
    },
  ],
  usage: {
    prompt_tokens: 50,
    completion_tokens: 12,
    total_tokens: 62,
    completion_tokens_details: { reasoning_tokens: 480 },
  },
};
