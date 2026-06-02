import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * Synthetic chain-of-thought emission: <thinking>...</thinking> followed by
 * the user-visible answer. `transformResponse` lifts the <thinking> block
 * into `message.reasoning_content` and strips it from `content` when
 * `synthetic.reasoning` is set (G7).
 */
export const reasoningThinking: ChatCompletionResponse = {
  id: "chatcmpl-syn-reasoning-thinking",
  object: "chat.completion",
  created: 1_700_000_010,
  model: "synthetic-test",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content:
          "<thinking>The user asked for the capital of France. " +
          "I know this is Paris.</thinking>\n\n" +
          "The capital of France is Paris.",
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 12, completion_tokens: 30, total_tokens: 42 },
};
