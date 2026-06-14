import type { ChatCompletionRequest } from "../../../src/types.js";

/** Plain single-user request. */
export const singleUser: ChatCompletionRequest = {
  model: "test-model",
  messages: [
    { role: "user", content: "What is the capital of France?" },
  ],
};

/** Multi-turn: query comes from the last user message. */
export const multiTurn: ChatCompletionRequest = {
  model: "test-model",
  messages: [
    { role: "system", content: "You are a helpful assistant." },
    { role: "user", content: "Hi, can you help me?" },
    { role: "assistant", content: "Of course. What do you need?" },
    { role: "user", content: "Latest news about the Paris Olympics" },
  ],
};

/** Array-form content. */
export const arrayContent: ChatCompletionRequest = {
  model: "test-model",
  messages: [
    {
      role: "user",
      content: [
        { type: "text", text: "Please tell me about " },
        { type: "text", text: "the weather in Tokyo today." },
      ],
    },
  ],
};

/** Empty string content. */
export const emptyUser: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "" }],
};

/** Messages without a user message (only a system). */
export const noUser: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "system", content: "You are a helpful assistant." }],
};

const LONG_WORDS = Array(200).fill("word").join(" ");

/** Overlong content — must truncate on a word boundary at 400 chars. */
export const overlong: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: LONG_WORDS }],
};

/** Whitespace-collapsible content. */
export const whitespace: ChatCompletionRequest = {
  model: "test-model",
  messages: [
    {
      role: "user",
      content: "   what   is\nthe\tmeaning   of\n\nlife?   ",
    },
  ],
};

export const allQueryFixtures = {
  singleUser,
  multiTurn,
  arrayContent,
  emptyUser,
  noUser,
  overlong,
  whitespace,
} as const;
