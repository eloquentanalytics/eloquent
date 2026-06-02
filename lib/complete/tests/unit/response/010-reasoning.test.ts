import { describe, it, expect } from "vitest";
import { transformResponse } from "../../../src/transform/response.js";
import { reasoningThinking } from "../../fixtures/responses/synthetic/reasoning-thinking.js";
import type {
  CapabilityFlags,
  ChatCompletionResponse,
} from "../../../src/types.js";

const synthetic: CapabilityFlags = {
  search: false,
  reasoning: true,
  tools: false,
};

describe("response 010 — synthetic reasoning only", () => {
  it("extracts <thinking>...</thinking> into reasoning_content", () => {
    const out = transformResponse(reasoningThinking, synthetic);
    const msg = out.choices[0].message;
    expect(msg.reasoning_content).toBe(
      "The user asked for the capital of France. " +
        "I know this is Paris."
    );
    expect(out.choices[0].finish_reason).toBe("stop");
  });

  it("strips <thinking> from user-visible content while preserving the answer", () => {
    const out = transformResponse(reasoningThinking, synthetic);
    const content = out.choices[0].message.content as string;
    expect(content).not.toContain("<thinking>");
    expect(content).not.toContain("</thinking>");
    expect(content).toBe("The capital of France is Paris.");
  });

  it("leaves content empty when the model produced only a <thinking> block", () => {
    const resp: ChatCompletionResponse = {
      id: "x",
      object: "chat.completion",
      created: 0,
      model: "m",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "<thinking>Just thinking, no answer yet.</thinking>",
          },
          finish_reason: "stop",
        },
      ],
    };
    const out = transformResponse(resp, synthetic);
    expect(out.choices[0].message.content).toBe("");
    expect(out.choices[0].message.reasoning_content).toBe(
      "Just thinking, no answer yet."
    );
  });

  it("concatenates multiple <thinking> blocks into a single reasoning_content", () => {
    const resp: ChatCompletionResponse = {
      id: "x",
      object: "chat.completion",
      created: 0,
      model: "m",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              "<thinking>First thought.</thinking>\n" +
              "Partial answer.\n" +
              "<thinking>Second thought.</thinking>\n" +
              "Final answer.",
          },
          finish_reason: "stop",
        },
      ],
    };
    const out = transformResponse(resp, synthetic);
    const msg = out.choices[0].message;
    expect(msg.reasoning_content).toBe("First thought.\n\nSecond thought.");
    expect(msg.content).not.toContain("<thinking>");
    expect(msg.content).toContain("Partial answer.");
    expect(msg.content).toContain("Final answer.");
  });

  it("leaves an unmatched <thinking> tag untouched (no half-extraction)", () => {
    const resp: ChatCompletionResponse = {
      id: "x",
      object: "chat.completion",
      created: 0,
      model: "m",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "<thinking>Unterminated block. The answer is 42.",
          },
          finish_reason: "stop",
        },
      ],
    };
    const out = transformResponse(resp, synthetic);
    const msg = out.choices[0].message;
    expect(msg.reasoning_content).toBeUndefined();
    expect(msg.content).toContain("<thinking>");
  });

  it("does not extract <thinking> when synthetic.reasoning is false", () => {
    const out = transformResponse(reasoningThinking, {
      search: false,
      reasoning: false,
      tools: false,
    });
    expect(out.choices[0].message.reasoning_content).toBeUndefined();
    expect(out.choices[0].message.content).toContain("<thinking>");
  });
});
