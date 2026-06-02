import { describe, it, expect } from "vitest";
import { transformResponse } from "../../src/transform/response.js";
import { toolSingle } from "../fixtures/responses/synthetic/tool-single.js";
import { toolMultiple } from "../fixtures/responses/synthetic/tool-multiple.js";
import { toolMalformed } from "../fixtures/responses/synthetic/tool-malformed.js";
import { toolCodefence } from "../fixtures/responses/synthetic/tool-codefence.js";
import { toolMissingArgs } from "../fixtures/responses/synthetic/tool-missing-args.js";
import { toolNestedBraces } from "../fixtures/responses/synthetic/tool-nested-braces.js";
import { reasoningThinking } from "../fixtures/responses/synthetic/reasoning-thinking.js";
import { searchQueryEcho } from "../fixtures/responses/synthetic/search-query-echo.js";
import { openaiToolCalls } from "../fixtures/responses/native/openai-tool-calls.js";
import { openaiParallelToolCalls } from "../fixtures/responses/native/openai-parallel-tool-calls.js";
import type {
  CapabilityFlags,
  ChatCompletionResponse,
} from "../../src/types.js";

const responseFixtures: [string, ChatCompletionResponse][] = [
  ["syn-tool-single", toolSingle],
  ["syn-tool-multiple", toolMultiple],
  ["syn-tool-malformed", toolMalformed],
  ["syn-tool-codefence", toolCodefence],
  ["syn-tool-missing-args", toolMissingArgs],
  ["syn-tool-nested-braces", toolNestedBraces],
  ["syn-reasoning-thinking", reasoningThinking],
  ["syn-search-query-echo", searchQueryEcho],
  ["nat-openai-tool-calls", openaiToolCalls],
  ["nat-openai-parallel-tool-calls", openaiParallelToolCalls],
];

const flagCombos: [string, CapabilityFlags][] = [
  ["s0r0t0", { search: false, reasoning: false, tools: false }],
  ["s1r0t0", { search: true, reasoning: false, tools: false }],
  ["s0r1t0", { search: false, reasoning: true, tools: false }],
  ["s0r0t1", { search: false, reasoning: false, tools: true }],
  ["s1r0t1", { search: true, reasoning: false, tools: true }],
  ["s0r1t1", { search: false, reasoning: true, tools: true }],
  ["s1r1t0", { search: true, reasoning: true, tools: false }],
  ["s1r1t1", { search: true, reasoning: true, tools: true }],
];

describe("snapshot — transformed response payloads (fixture × synthetic flags)", () => {
  describe.each(responseFixtures)("response: %s", (name, response) => {
    describe.each(flagCombos)("synthetic: %s", (combo, synthetic) => {
      it("matches the locked snapshot", () => {
        const out = transformResponse(response, synthetic);
        expect(out).toMatchSnapshot(`${name}__${combo}`);
      });
    });
  });
});
