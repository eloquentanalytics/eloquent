import type { ChatCompletionRequest } from "../../../src/types.js";

export const toolsSingleFunction: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "What is the weather in London?" }],
  tools: [
    {
      type: "function",
      function: {
        name: "get_weather",
        description: "Get the current weather for a location",
        parameters: {
          type: "object",
          properties: {
            location: { type: "string", description: "City name" },
          },
          required: ["location"],
        },
      },
    },
  ],
};

export const toolsMultipleFunctions: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Book a flight and hotel" }],
  tools: [
    {
      type: "function",
      function: {
        name: "search_flights",
        description: "Search for available flights",
        parameters: {
          type: "object",
          properties: {
            from: { type: "string" },
            to: { type: "string" },
            date: { type: "string" },
          },
          required: ["from", "to", "date"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "search_hotels",
        description: "Search for available hotels",
        parameters: {
          type: "object",
          properties: {
            city: { type: "string" },
            checkin: { type: "string" },
            checkout: { type: "string" },
          },
          required: ["city"],
        },
      },
    },
  ],
};

export const toolsWithChoiceAuto: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Maybe check the weather" }],
  tools: [
    {
      type: "function",
      function: {
        name: "get_weather",
        description: "Get weather",
        parameters: { type: "object", properties: { location: { type: "string" } } },
      },
    },
  ],
  tool_choice: "auto",
};

export const toolsWithChoiceRequired: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "You must call a function" }],
  tools: [
    {
      type: "function",
      function: {
        name: "get_weather",
        description: "Get weather",
        parameters: { type: "object", properties: { location: { type: "string" } } },
      },
    },
  ],
  tool_choice: "required",
};

export const toolsWithChoiceNamed: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Call get_weather specifically" }],
  tools: [
    {
      type: "function",
      function: {
        name: "get_weather",
        description: "Get weather",
        parameters: { type: "object", properties: { location: { type: "string" } } },
      },
    },
  ],
  tool_choice: { type: "function", function: { name: "get_weather" } },
};

export const allVariants = {
  toolsSingleFunction,
  toolsMultipleFunctions,
  toolsWithChoiceAuto,
  toolsWithChoiceRequired,
  toolsWithChoiceNamed,
} as const;
