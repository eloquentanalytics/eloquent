import { describe, it, expect } from "vitest";
import { transformResponse } from "../../../src/transform/response.js";
import type { CapabilityFlags, ChatCompletionResponse } from "../../../src/types.js";
import { validateResponse } from "../../helpers/validators.js";

const noSynthetic: CapabilityFlags = {
  search: false,
  reasoning: false,
  tools: false,
};

const baseResponse: ChatCompletionResponse = {
  id: "chatcmpl-resp-000",
  object: "chat.completion",
  created: 1_700_000_000,
  model: "test",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "Hello, world!" },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 4, completion_tokens: 4, total_tokens: 8 },
};

describe("response 000 — no synthetic capabilities", () => {
  it("is a referential pass-through when nothing synthetic", () => {
    const out = transformResponse(baseResponse, noSynthetic);
    expect(out).toBe(baseResponse);
  });

  it("preserves all fields deeply", () => {
    const out = transformResponse(baseResponse, noSynthetic);
    expect(out).toEqual(baseResponse);
    validateResponse(out);
  });

  it("does not strip <function_call> blocks when synthetic.tools=false", () => {
    const resp: ChatCompletionResponse = {
      ...baseResponse,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              "Result: <function_call>{\"name\":\"x\",\"arguments\":{}}</function_call>",
          },
          finish_reason: "stop",
        },
      ],
    };
    const out = transformResponse(resp, noSynthetic);
    const content = out.choices[0].message.content as string;
    expect(content).toContain("<function_call>");
    expect(out.choices[0].message.tool_calls).toBeUndefined();
  });

  it("does not strip <search_query> echoes when synthetic.search=false", () => {
    const resp: ChatCompletionResponse = {
      ...baseResponse,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "Answer. <search_query>q</search_query>",
          },
          finish_reason: "stop",
        },
      ],
    };
    const out = transformResponse(resp, noSynthetic);
    const content = out.choices[0].message.content as string;
    expect(content).toContain("<search_query>");
  });
});
