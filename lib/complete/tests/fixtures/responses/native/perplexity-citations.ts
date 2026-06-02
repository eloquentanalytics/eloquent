import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * Perplexity-style: top-level `citations` array beside the OpenAI shape.
 * Pass-through today; provider adapters (G14) may surface this differently.
 */
export const perplexityCitations: ChatCompletionResponse & {
  citations?: string[];
} = {
  id: "chatcmpl-native-perplexity-citations",
  object: "chat.completion",
  created: 1_710_000_006,
  model: "perplexity/sonar-pro",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: "According to multiple sources, the value is increasing.",
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 16, completion_tokens: 11, total_tokens: 27 },
  citations: [
    "https://example.com/cite1",
    "https://example.com/cite2",
    "https://example.com/cite3",
  ],
};
