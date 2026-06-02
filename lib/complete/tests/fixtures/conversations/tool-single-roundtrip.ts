import type {
  ChatCompletionRequest,
  ChatMessage,
} from "../../../src/types.js";

/**
 * Multi-turn conversation: user → assistant tool_call → tool result → user
 * follow-up. Used by `tests/unit/multiturn.test.ts` (currently `it.todo`,
 * G9).
 */
export const toolSingleRoundtrip: ChatMessage[] = [
  { role: "user", content: "What's the weather in London?" },
  {
    role: "assistant",
    content: "",
    tool_calls: [
      {
        id: "call_round_001",
        type: "function",
        function: {
          name: "get_weather",
          arguments: '{"location":"London"}',
        },
      },
    ],
  },
  {
    role: "tool",
    tool_call_id: "call_round_001",
    content: '{"tempC":12,"condition":"cloudy"}',
  },
  { role: "user", content: "Thanks. What about Paris?" },
];

export const toolSingleRoundtripRequest: ChatCompletionRequest = {
  model: "test-model",
  messages: toolSingleRoundtrip,
  tools: [
    {
      type: "function",
      function: {
        name: "get_weather",
        description: "Get the current weather for a city",
        parameters: {
          type: "object",
          properties: { location: { type: "string" } },
          required: ["location"],
        },
      },
    },
  ],
};
