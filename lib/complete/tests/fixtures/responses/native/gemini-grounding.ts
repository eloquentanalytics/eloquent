import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * Gemini-style grounding metadata sidecar. The service currently does not
 * specially parse this — pass-through.
 */
export interface GeminiGroundingChunk {
  web?: { uri: string; title: string };
}

export interface GeminiGroundingMetadata {
  searchEntryPoint?: { renderedContent: string };
  groundingChunks?: GeminiGroundingChunk[];
}

export const geminiGrounding: ChatCompletionResponse & {
  choices: (ChatCompletionResponse["choices"][number] & {
    grounding_metadata?: GeminiGroundingMetadata;
  })[];
} = {
  id: "chatcmpl-native-gemini-grounding",
  object: "chat.completion",
  created: 1_710_000_005,
  model: "gemini/gemini-2.5-pro",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: "Recent reports indicate widespread adoption.",
      },
      finish_reason: "stop",
      grounding_metadata: {
        searchEntryPoint: { renderedContent: "<a>related searches</a>" },
        groundingChunks: [
          { web: { uri: "https://example.com/a", title: "Source A" } },
          { web: { uri: "https://example.com/b", title: "Source B" } },
        ],
      },
    },
  ],
  usage: { prompt_tokens: 14, completion_tokens: 10, total_tokens: 24 },
};
