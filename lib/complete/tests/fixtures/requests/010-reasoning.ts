import type { ChatCompletionRequest } from "../../../src/types.js";

export const reasoning: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Solve this math problem step by step" }],
  reasoning_effort: "high",
};

/** Negative case: "none" should NOT be detected as reasoning */
export const reasoningNone: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Simple greeting" }],
  reasoning_effort: "none",
};

export const allVariants = { reasoning } as const;
