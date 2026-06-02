import type {
  ChatCompletionRequest,
  ChatMessage,
} from "../../../src/types.js";

/**
 * Two-step tool chain in the same conversation: user → assistant tool_call A
 * → tool result A → assistant tool_call B → tool result B → user follow-up.
 * Used by `tests/unit/multiturn.test.ts` (currently `it.todo`, G9).
 */
export const toolChainTwoCalls: ChatMessage[] = [
  { role: "user", content: "Book the cheapest flight LHR→JFK Friday." },
  {
    role: "assistant",
    content: "",
    tool_calls: [
      {
        id: "call_chain_001",
        type: "function",
        function: {
          name: "search_flights",
          arguments: '{"from":"LHR","to":"JFK","date":"2026-04-17"}',
        },
      },
    ],
  },
  {
    role: "tool",
    tool_call_id: "call_chain_001",
    content: '[{"airline":"BA","price":420},{"airline":"DL","price":380}]',
  },
  {
    role: "assistant",
    content: "",
    tool_calls: [
      {
        id: "call_chain_002",
        type: "function",
        function: {
          name: "book_flight",
          arguments: '{"airline":"DL","price":380}',
        },
      },
    ],
  },
  {
    role: "tool",
    tool_call_id: "call_chain_002",
    content: '{"booking_id":"BX-9911","status":"confirmed"}',
  },
  { role: "user", content: "Great. Email me the itinerary." },
];

export const toolChainTwoCallsRequest: ChatCompletionRequest = {
  model: "test-model",
  messages: toolChainTwoCalls,
  tools: [
    {
      type: "function",
      function: {
        name: "search_flights",
        parameters: {
          type: "object",
          properties: {
            from: { type: "string" },
            to: { type: "string" },
            date: { type: "string" },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "book_flight",
        parameters: {
          type: "object",
          properties: {
            airline: { type: "string" },
            price: { type: "number" },
          },
        },
      },
    },
  ],
};
