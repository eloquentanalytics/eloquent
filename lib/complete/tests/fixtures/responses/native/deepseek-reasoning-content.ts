import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * DeepSeek-style: assistant message has both `content` and `reasoning_content`.
 * The transformer does not yet normalise the reasoning field (G7); the
 * response should pass through unchanged.
 */
export const deepseekReasoningContent: ChatCompletionResponse & {
  choices: (ChatCompletionResponse["choices"][number] & {
    message: ChatCompletionResponse["choices"][number]["message"] & {
      reasoning_content?: string;
    };
  })[];
} = {
  id: "chatcmpl-native-deepseek-reasoning",
  object: "chat.completion",
  created: 1_710_000_003,
  model: "deepseek-reasoner",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: "The answer is 42.",
        reasoning_content:
          "Let me think... 6 * 7 = 42. So the answer is 42.",
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 18, completion_tokens: 8, total_tokens: 26 },
};
