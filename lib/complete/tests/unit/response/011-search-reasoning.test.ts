import { describe, it, expect } from "vitest";
import { transformResponse } from "../../../src/transform/response.js";
import { searchQueryEcho } from "../../fixtures/responses/synthetic/search-query-echo.js";
import { reasoningThinking } from "../../fixtures/responses/synthetic/reasoning-thinking.js";
import type {
  CapabilityFlags,
  ChatCompletionResponse,
} from "../../../src/types.js";

const synthetic: CapabilityFlags = {
  search: true,
  reasoning: true,
  tools: false,
};

describe("response 011 — synthetic search + reasoning", () => {
  it("strips <search_query> echo and extracts <thinking> into reasoning_content", () => {
    const combined: ChatCompletionResponse = {
      id: "chatcmpl-resp-011",
      object: "chat.completion",
      created: 1_700_000_011,
      model: "test",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              "<thinking>Looking at the results.</thinking>\n" +
              "Answer based on the docs. <search_query>echo q</search_query> Done.",
          },
          finish_reason: "stop",
        },
      ],
    };

    const out = transformResponse(combined, synthetic);
    const msg = out.choices[0].message;
    const content = msg.content as string;
    expect(content).not.toContain("<search_query>");
    expect(content).not.toContain("<thinking>");
    expect(msg.reasoning_content).toBe("Looking at the results.");
    expect(content).toContain("Answer based on the docs.");
    expect(content).toContain("Done.");
  });

  it("each fixture in isolation behaves correctly with combined flags", () => {
    const a = transformResponse(searchQueryEcho, synthetic);
    expect((a.choices[0].message.content as string)).not.toContain(
      "<search_query>"
    );

    const b = transformResponse(reasoningThinking, synthetic);
    const bMsg = b.choices[0].message;
    expect(bMsg.reasoning_content).toBe(
      "The user asked for the capital of France. I know this is Paris."
    );
    expect(bMsg.content).toBe("The capital of France is Paris.");
  });
});
