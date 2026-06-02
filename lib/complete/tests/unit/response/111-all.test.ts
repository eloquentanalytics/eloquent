import { describe, it, expect } from "vitest";
import { transformResponse } from "../../../src/transform/response.js";
import {
  assertStableToolCallIds,
  assertSyntheticResponseReconstructed,
} from "../../helpers/validators.js";
import type {
  CapabilityFlags,
  ChatCompletionResponse,
} from "../../../src/types.js";

const synthetic: CapabilityFlags = {
  search: true,
  reasoning: true,
  tools: true,
};

describe("response 111 — all synthetic capabilities", () => {
  it("tool extraction wins; finish_reason flips to tool_calls", () => {
    const resp: ChatCompletionResponse = {
      id: "chatcmpl-resp-111",
      object: "chat.completion",
      created: 1_700_000_111,
      model: "test",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              "<thinking>Plan the search.</thinking>\n" +
              "<search_query>weather paris</search_query>\n" +
              `<function_call>{"name": "get_weather", "arguments": {"location": "Paris"}}</function_call>`,
          },
          finish_reason: "stop",
        },
      ],
    };
    const out = transformResponse(resp, synthetic);
    const choice = out.choices[0];
    expect(choice.finish_reason).toBe("tool_calls");
    expect(choice.message.tool_calls).toHaveLength(1);
    expect(choice.message.tool_calls![0].function.name).toBe("get_weather");
    // G7: reasoning extraction fires before the tool branch, so <thinking>
    // is lifted into reasoning_content even on the tool-extraction path.
    expect(choice.message.reasoning_content).toBe("Plan the search.");
    expect(choice.message.content).not.toContain("<thinking>");
    assertStableToolCallIds(out);
    assertSyntheticResponseReconstructed(out, {
      ...synthetic,
      // search stripping still sits after the tool early-return; that
      // contract is documented in 101-search-tools.test.ts.
      search: false,
    });
  });

  it("plain assistant message with no synthetic tags is structurally preserved", () => {
    const resp: ChatCompletionResponse = {
      id: "y",
      object: "chat.completion",
      created: 1,
      model: "m",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "Plain text answer." },
          finish_reason: "stop",
        },
      ],
    };
    const out = transformResponse(resp, synthetic);
    expect(out.choices[0].message.content).toBe("Plain text answer.");
    expect(out.choices[0].finish_reason).toBe("stop");
  });
});
