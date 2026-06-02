import type { ChatCompletionResponse } from "../../../../src/types.js";

/**
 * The model emits a stray <search_query> tag despite results being injected
 * upstream. The transformer must strip the echo when synthetic.search is on.
 */
export const searchQueryEcho: ChatCompletionResponse = {
  id: "chatcmpl-syn-search-echo",
  object: "chat.completion",
  created: 1_700_000_020,
  model: "synthetic-test",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content:
          "Based on the results, the answer is 42. " +
          "<search_query>meaning of life</search_query>" +
          " Hope that helps.",
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 30, completion_tokens: 25, total_tokens: 55 },
};
