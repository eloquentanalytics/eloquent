import { describe, it, expect } from "vitest";
import {
  assertNoCoTLeak,
  assertOpenAIErrorShape,
  assertStableToolCallIds,
  assertSyntheticResponseReconstructed,
} from "../helpers/validators.js";
import type { ChatCompletionResponse } from "../../src/types.js";

describe("validators — §7.4 assertion helpers", () => {
  describe("assertOpenAIErrorShape", () => {
    it("accepts a valid OpenAI error envelope", () => {
      expect(() =>
        assertOpenAIErrorShape({
          error: {
            message: "Bad request",
            type: "invalid_request_error",
            param: "model",
            code: "model_not_found",
          },
        })
      ).not.toThrow();
    });

    it("accepts code: null", () => {
      expect(() =>
        assertOpenAIErrorShape({
          error: { message: "x", type: "y", code: null },
        })
      ).not.toThrow();
    });

    it("rejects when error key is missing", () => {
      expect(() => assertOpenAIErrorShape({})).toThrow();
    });

    it("rejects when message is empty", () => {
      expect(() =>
        assertOpenAIErrorShape({ error: { message: "", type: "x" } })
      ).toThrow();
    });

    it("rejects when type is missing", () => {
      expect(() =>
        assertOpenAIErrorShape({ error: { message: "x" } })
      ).toThrow();
    });

    it("rejects null body", () => {
      expect(() => assertOpenAIErrorShape(null)).toThrow();
    });

    it("rejects when code is non-string", () => {
      expect(() =>
        assertOpenAIErrorShape({
          error: { message: "x", type: "y", code: 42 },
        })
      ).toThrow();
    });
  });

  describe("assertNoCoTLeak", () => {
    const wrap = (content: string): ChatCompletionResponse => ({
      id: "x",
      object: "chat.completion",
      created: 0,
      model: "m",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: "stop",
        },
      ],
    });

    it("passes plain content", () => {
      expect(() => assertNoCoTLeak(wrap("just an answer"))).not.toThrow();
    });

    it("rejects <thinking>", () => {
      expect(() => assertNoCoTLeak(wrap("<thinking>x</thinking>"))).toThrow();
    });

    it("rejects <reasoning>", () => {
      expect(() => assertNoCoTLeak(wrap("<reasoning>x</reasoning>"))).toThrow();
    });

    it("rejects <search_query>", () => {
      expect(() =>
        assertNoCoTLeak(wrap("<search_query>x</search_query>"))
      ).toThrow();
    });
  });

  describe("assertSyntheticResponseReconstructed", () => {
    const baseChoice = (overrides: Record<string, unknown> = {}) => ({
      id: "x",
      object: "chat.completion" as const,
      created: 0,
      model: "m",
      choices: [
        {
          index: 0,
          message: { role: "assistant" as const, content: "ok" },
          finish_reason: "stop" as const,
          ...overrides,
        },
      ],
    });

    it("passes when synthetic.tools and there is one tool_calls + finish_reason=tool_calls", () => {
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
              content: "",
              tool_calls: [
                {
                  id: "call_synthetic_0",
                  type: "function",
                  function: { name: "x", arguments: "{}" },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      };
      expect(() =>
        assertSyntheticResponseReconstructed(resp, {
          search: false,
          reasoning: false,
          tools: true,
        })
      ).not.toThrow();
    });

    it("rejects when synthetic.tools and there are 2 tool_calls", () => {
      const resp = baseChoice({
        message: {
          role: "assistant",
          content: "",
          tool_calls: [
            { id: "a", type: "function", function: { name: "x", arguments: "{}" } },
            { id: "b", type: "function", function: { name: "y", arguments: "{}" } },
          ],
        },
        finish_reason: "tool_calls",
      }) as ChatCompletionResponse;
      expect(() =>
        assertSyntheticResponseReconstructed(resp, {
          search: false,
          reasoning: false,
          tools: true,
        })
      ).toThrow();
    });
  });

  describe("assertStableToolCallIds", () => {
    const respWith = (calls: { id: string; name: string; args: string }[]): ChatCompletionResponse => ({
      id: "x",
      object: "chat.completion",
      created: 0,
      model: "m",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "",
            tool_calls: calls.map((c) => ({
              id: c.id,
              type: "function",
              function: { name: c.name, arguments: c.args },
            })),
          },
          finish_reason: "tool_calls",
        },
      ],
    });

    it("accepts well-formed synthetic ids (content-hash, G9)", () => {
      expect(() =>
        assertStableToolCallIds(
          respWith([{ id: "call_synthetic_0123456789ab", name: "x", args: "{}" }])
        )
      ).not.toThrow();
    });

    it("rejects legacy digit-counter synthetic id", () => {
      expect(() =>
        assertStableToolCallIds(
          respWith([{ id: "call_synthetic_0", name: "x", args: "{}" }])
        )
      ).toThrow();
    });

    it("rejects malformed synthetic id", () => {
      expect(() =>
        assertStableToolCallIds(
          respWith([{ id: "call_synthetic_xyz", name: "x", args: "{}" }])
        )
      ).toThrow();
    });

    it("rejects when prior id reused with different name", () => {
      const prior = respWith([{ id: "call_x", name: "a", args: "{}" }]);
      const next = respWith([{ id: "call_x", name: "b", args: "{}" }]);
      expect(() => assertStableToolCallIds(next, prior)).toThrow();
    });

    it("accepts when prior id reused with same name and args", () => {
      const prior = respWith([{ id: "call_x", name: "a", args: '{"k":1}' }]);
      const next = respWith([{ id: "call_x", name: "a", args: '{"k":1}' }]);
      expect(() => assertStableToolCallIds(next, prior)).not.toThrow();
    });
  });
});
