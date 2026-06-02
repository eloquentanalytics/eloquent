import { describe, it, expect } from "vitest";
import { transformRequest } from "../../src/transform/request.js";
import { transformResponse } from "../../src/transform/response.js";
import { resolveFlags } from "../../src/capabilities.js";
import { openaiParallelToolCalls } from "../fixtures/responses/native/openai-parallel-tool-calls.js";
import { openaiToolCalls } from "../fixtures/responses/native/openai-tool-calls.js";
import type {
  CapabilityFlags,
  ChatCompletionRequest,
} from "../../src/types.js";

const flags = (
  search = false,
  reasoning = false,
  tools = false
): CapabilityFlags => ({ search, reasoning, tools });

describe("simplified surface (top-level contracts)", () => {
  describe("G11 — tool_choice is always stripped", () => {
    const baseTools: ChatCompletionRequest["tools"] = [
      {
        type: "function",
        function: {
          name: "ping",
          parameters: { type: "object", properties: {} },
        },
      },
    ];

    it('strips tool_choice: "required" on the synthetic-tools dispatch path', () => {
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [{ role: "user", content: "go" }],
        tools: baseTools,
        tool_choice: "required",
      };
      const out = transformRequest(req, flags(), flags(false, false, true));
      expect(out.tool_choice).toBeUndefined();
    });

    it("strips a named tool_choice on the native dispatch path", () => {
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [{ role: "user", content: "go" }],
        tools: baseTools,
        tool_choice: { type: "function", function: { name: "ping" } },
      };
      const out = transformRequest(
        req,
        flags(false, false, true), // native tools=true → native dispatch
        flags(false, false, true)
      );
      expect(out.tool_choice).toBeUndefined();
    });

    it('strips tool_choice: "auto" too', () => {
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [{ role: "user", content: "go" }],
        tools: baseTools,
        tool_choice: "auto",
      };
      const out = transformRequest(req, flags(false, false, true), flags(false, false, true));
      expect(out.tool_choice).toBeUndefined();
    });
  });

  describe("web_search_options.search_context_size is not forwarded", () => {
    it("is removed when synthetic.search and the executor has not run yet", () => {
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [{ role: "user", content: "go" }],
        web_search_options: { search_context_size: "high" },
      };
      // Synthetic search path strips it defensively.
      const out = transformRequest(req, flags(), flags(true));
      expect(out.web_search_options).toBeUndefined();
    });

    it("(NOTE) native search profiles forward web_search_options today", () => {
      // This test documents current behaviour: when the model natively
      // supports search, transformRequest leaves web_search_options on the
      // request (no synthetic-search branch runs). This is intentionally
      // captured so a future tightening surfaces as test churn.
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [{ role: "user", content: "go" }],
        web_search_options: { search_context_size: "medium" },
      };
      const out = transformRequest(req, flags(true), flags(true));
      expect(out.web_search_options).toEqual({ search_context_size: "medium" });
    });
  });

  describe("reasoning_effort levels collapse to identical wire output", () => {
    const buildReq = (
      effort: "low" | "medium" | "high"
    ): ChatCompletionRequest => ({
      model: "m",
      messages: [{ role: "user", content: "go" }],
      reasoning_effort: effort,
    });

    it("low/medium/high produce identical synthetic-reasoning output", () => {
      const native = flags();
      const requested = flags(false, true, false);
      const a = transformRequest(buildReq("low"), native, requested);
      const b = transformRequest(buildReq("medium"), native, requested);
      const c = transformRequest(buildReq("high"), native, requested);
      // The synthetic branch deletes reasoning_effort and appends the same
      // chain-of-thought suffix for all three.
      expect(a).toEqual(b);
      expect(b).toEqual(c);
    });

    it("'none' is equivalent to absent (no synthetic transformation)", () => {
      const reqA: ChatCompletionRequest = {
        model: "m",
        messages: [{ role: "user", content: "go" }],
        reasoning_effort: "none",
      };
      const reqB: ChatCompletionRequest = {
        model: "m",
        messages: [{ role: "user", content: "go" }],
      };
      // detectCapabilities returns reasoning=false for "none", so a request
      // with `reasoning_effort: "none"` should round-trip unchanged through
      // transformRequest with flags(false).
      const native = flags();
      const requested = flags();
      const outA = transformRequest(reqA, native, requested);
      const outB = transformRequest(reqB, native, requested);
      expect(outA).toBe(reqA);
      expect(outB).toBe(reqB);
    });
  });

  describe("G8 — native parallel tool_calls collapse to first", () => {
    it("transformResponse trims a 2-call native response to 1", () => {
      const out = transformResponse(openaiParallelToolCalls, flags());
      expect(out.choices[0].message.tool_calls).toHaveLength(1);
      expect(out.choices[0].message.tool_calls![0].id).toBe("call_first");
    });

    it("a single-call native response is preserved exactly", () => {
      const out = transformResponse(openaiToolCalls, flags());
      expect(out).toEqual(openaiToolCalls);
    });
  });

  describe("native dispatch (no synthetic) is otherwise pass-through", () => {
    it("returns request reference unchanged when no transforms apply", () => {
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [{ role: "user", content: "x" }],
      };
      const out = transformRequest(req, resolveFlags({}), flags());
      expect(out).toBe(req);
    });
  });
});
