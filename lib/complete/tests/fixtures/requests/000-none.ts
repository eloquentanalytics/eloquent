import type { ChatCompletionRequest } from "../../../src/types.js";

export const none: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Hello, world!" }],
};

export const allVariants = { none } as const;
