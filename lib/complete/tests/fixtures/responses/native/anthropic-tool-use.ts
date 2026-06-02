import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * Anthropic-shape (as raw): assistant message has `content: [{type:"tool_use"}]`.
 * LiteLLM normally normalises this to OpenAI-shape `tool_calls` itself, but
 * the service must handle the raw shape gracefully — for now: pass-through.
 */
export interface AnthropicToolUsePart {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AnthropicTextPart {
  type: "text";
  text: string;
}

export type AnthropicContentPart = AnthropicTextPart | AnthropicToolUsePart;

export const anthropicToolUse: ChatCompletionResponse & {
  choices: (Omit<ChatCompletionResponse["choices"][number], "message"> & {
    message: Omit<
      ChatCompletionResponse["choices"][number]["message"],
      "content"
    > & {
      content: string | AnthropicContentPart[];
    };
  })[];
} = {
  id: "chatcmpl-native-anthropic-tool",
  object: "chat.completion",
  created: 1_710_000_004,
  model: "anthropic/claude-3-5-sonnet",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "I will check the weather." },
          {
            type: "tool_use",
            id: "toolu_01ABCDEF",
            name: "get_weather",
            input: { location: "Berlin" },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
  usage: { prompt_tokens: 22, completion_tokens: 18, total_tokens: 40 },
};
