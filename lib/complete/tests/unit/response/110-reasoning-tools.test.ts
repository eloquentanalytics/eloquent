import { describe, it, expect } from "vitest";
import { transformResponse } from "../../../src/transform/response.js";
import { toolSingle } from "../../fixtures/responses/synthetic/tool-single.js";
import { reasoningThinking } from "../../fixtures/responses/synthetic/reasoning-thinking.js";
import {
  assertStableToolCallIds,
  assertSyntheticResponseReconstructed,
} from "../../helpers/validators.js";
import type {
  CapabilityFlags,
  ChatCompletionResponse,
} from "../../../src/types.js";

const synthetic: CapabilityFlags = {
  search: false,
  reasoning: true,
  tools: true,
};

describe("response 110 — synthetic reasoning + tools", () => {
  it("extracts the function call (reasoning fixture had no <thinking> near a call)", () => {
    const out = transformResponse(toolSingle, synthetic);
    expect(out.choices[0].message.tool_calls).toHaveLength(1);
    assertStableToolCallIds(out);
    assertSyntheticResponseReconstructed(out, { ...synthetic, reasoning: false });
  });

  it("extracts <thinking> when no tool block is present", () => {
    const out = transformResponse(reasoningThinking, synthetic);
    const msg = out.choices[0].message;
    expect(msg.reasoning_content).toBe(
      "The user asked for the capital of France. I know this is Paris."
    );
    expect(msg.content).toBe("The capital of France is Paris.");
  });

  it("combined <thinking> + <function_call>: tool extracted AND <thinking> lifted", () => {
    const resp: ChatCompletionResponse = {
      id: "chatcmpl-resp-110",
      object: "chat.completion",
      created: 1_700_000_110,
      model: "test",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              "<thinking>I should check the weather.</thinking>\n" +
              `<function_call>{"name": "get_weather", "arguments": {"location": "Berlin"}}</function_call>`,
          },
          finish_reason: "stop",
        },
      ],
    };
    const out = transformResponse(resp, synthetic);
    const choice = out.choices[0];
    expect(choice.message.tool_calls).toHaveLength(1);
    expect(choice.message.tool_calls![0].function.name).toBe("get_weather");
    expect(choice.message.content).not.toContain("<function_call>");
    expect(choice.message.content).not.toContain("<thinking>");
    expect(choice.message.reasoning_content).toBe("I should check the weather.");
    expect(choice.finish_reason).toBe("tool_calls");
  });
});
