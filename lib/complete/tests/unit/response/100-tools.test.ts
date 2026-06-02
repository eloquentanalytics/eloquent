import { describe, it, expect } from "vitest";
import { transformResponse } from "../../../src/transform/response.js";
import { toolSingle } from "../../fixtures/responses/synthetic/tool-single.js";
import {
  assertNoCoTLeak,
  assertStableToolCallIds,
  assertSyntheticResponseReconstructed,
} from "../../helpers/validators.js";
import type { CapabilityFlags } from "../../../src/types.js";

// Scope of this file (per spec §7.2.1): the 100 cap combo contract — i.e.,
// "synthetic tool reconstruction from <function_call> blocks" for the happy
// path. Parser edge cases (malformed JSON, multiple blocks/G8, code fences,
// missing args, nested braces) are owned by tests/unit/extraction.test.ts,
// and the full fixture × flag matrix is locked by
// tests/snapshot/response-transforms.test.ts.

const synthetic: CapabilityFlags = {
  search: false,
  reasoning: false,
  tools: true,
};

describe("response 100 — synthetic tools only", () => {
  describe("single well-formed <function_call>", () => {
    const out = transformResponse(toolSingle, synthetic);
    const choice = out.choices[0];

    it("produces exactly one tool_calls entry", () => {
      expect(choice.message.tool_calls).toHaveLength(1);
    });

    it("parses name and arguments correctly", () => {
      const call = choice.message.tool_calls![0];
      expect(call.function.name).toBe("get_weather");
      expect(JSON.parse(call.function.arguments)).toEqual({ location: "London" });
    });

    it("scrubs the <function_call> block from content", () => {
      expect(choice.message.content).not.toContain("<function_call>");
    });

    it('sets finish_reason to "tool_calls"', () => {
      expect(choice.finish_reason).toBe("tool_calls");
    });

    it("passes the §7.4 reconstruction + stable-id helpers", () => {
      assertSyntheticResponseReconstructed(out, synthetic);
      assertStableToolCallIds(out);
      assertNoCoTLeak(out);
    });
  });
});
