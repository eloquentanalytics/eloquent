import { describe, it, expect } from "vitest";
import { transformResponse } from "../../../src/transform/response.js";
import {
  assertNoCoTLeak,
  assertSyntheticResponseReconstructed,
} from "../../helpers/validators.js";
import { searchQueryEcho } from "../../fixtures/responses/synthetic/search-query-echo.js";
import type { CapabilityFlags, ChatCompletionResponse } from "../../../src/types.js";

const synthetic: CapabilityFlags = {
  search: true,
  reasoning: false,
  tools: false,
};

describe("response 001 — synthetic search only", () => {
  it("strips a stray <search_query> echo", () => {
    const out = transformResponse(searchQueryEcho, synthetic);
    const content = out.choices[0].message.content as string;
    expect(content).not.toContain("<search_query>");
    expect(content).toContain("Based on the results");
    expect(content).toContain("Hope that helps");
    assertNoCoTLeak(out);
    assertSyntheticResponseReconstructed(out, synthetic);
  });

  it("is pass-through when content has no <search_query> echo", () => {
    const resp: ChatCompletionResponse = {
      id: "x",
      object: "chat.completion",
      created: 1,
      model: "m",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "Plain answer." },
          finish_reason: "stop",
        },
      ],
    };
    const out = transformResponse(resp, synthetic);
    expect(out.choices[0].message.content).toBe("Plain answer.");
    assertNoCoTLeak(out);
  });

  it("preserves finish_reason when no tool extraction occurs", () => {
    const out = transformResponse(searchQueryEcho, synthetic);
    expect(out.choices[0].finish_reason).toBe("stop");
  });
});
