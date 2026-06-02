import { describe, it, expect } from "vitest";
import { transformRequest } from "../../src/transform/request.js";
import { transformResponse } from "../../src/transform/response.js";
import type {
  CapabilityFlags,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatMessage,
} from "../../src/types.js";

const flags = (
  search = false,
  reasoning = false,
  tools = false
): CapabilityFlags => ({ search, reasoning, tools });

describe("message shapes", () => {
  describe("array-form content (G13)", () => {
    it("synthetic reasoning preserves array shape on the last user message", () => {
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Solve: 2+2." },
              { type: "text", text: " Show your work." },
            ],
          },
        ],
        reasoning_effort: "high",
      };
      const out = transformRequest(req, flags(), flags(false, true, false));
      const msg = out.messages[out.messages.length - 1];
      expect(Array.isArray(msg.content)).toBe(true);
      const parts = msg.content as { type: string; text: string }[];
      const joined = parts.map((p) => p.text).join("");
      expect(joined).toContain("Let's think step by step.");
      expect(joined).toContain("<thinking>");
      // Original parts must remain identical and in order.
      expect(parts[0]).toEqual({ type: "text", text: "Solve: 2+2." });
      expect(parts[1]).toEqual({ type: "text", text: " Show your work." });
    });

    it("string content keeps the legacy single-string shape", () => {
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [{ role: "user", content: "Solve: 2+2." }],
        reasoning_effort: "high",
      };
      const out = transformRequest(req, flags(), flags(false, true, false));
      const msg = out.messages[out.messages.length - 1];
      expect(typeof msg.content).toBe("string");
      expect(msg.content).toContain("Solve: 2+2.");
      expect(msg.content).toContain("Let's think step by step.");
      expect(msg.content).toContain("<thinking>");
    });
  });

  describe("system message handling", () => {
    it("absent: synthetic tools inject a new leading system message", () => {
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [{ role: "user", content: "go" }],
        tools: [
          {
            type: "function",
            function: {
              name: "ping",
              parameters: { type: "object", properties: {} },
            },
          },
        ],
      };
      const out = transformRequest(req, flags(), flags(false, false, true));
      expect(out.messages[0].role).toBe("system");
      expect(out.messages[1].role).toBe("user");
    });

    it("present: synthetic tools append to the first system message", () => {
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [
          { role: "system", content: "You are helpful." },
          { role: "user", content: "go" },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "ping",
              parameters: { type: "object", properties: {} },
            },
          },
        ],
      };
      const out = transformRequest(req, flags(), flags(false, false, true));
      expect(out.messages).toHaveLength(2);
      const sysContent = out.messages[0].content as string;
      expect(sysContent).toContain("You are helpful.");
      expect(sysContent).toContain("function_call");
    });

    it("multiple system messages: subsequent ones are preserved", () => {
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [
          { role: "system", content: "Sys 1" },
          { role: "system", content: "Sys 2" },
          { role: "user", content: "go" },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "ping",
              parameters: { type: "object", properties: {} },
            },
          },
        ],
      };
      const out = transformRequest(req, flags(), flags(false, false, true));
      expect(out.messages).toHaveLength(3);
      expect(out.messages[0].role).toBe("system");
      expect(out.messages[1].role).toBe("system");
      expect(out.messages[1].content).toBe("Sys 2");
    });
  });

  describe("assistant message with both content and tool_calls", () => {
    it("survives request transform unchanged when no synthetic apply", () => {
      const message: ChatMessage = {
        role: "assistant",
        content: "Calling…",
        tool_calls: [
          {
            id: "call_x",
            type: "function",
            function: { name: "ping", arguments: "{}" },
          },
        ],
      };
      const req: ChatCompletionRequest = {
        model: "m",
        messages: [{ role: "user", content: "go" }, message],
      };
      const out = transformRequest(req, flags(), flags());
      expect(out).toBe(req);
      expect(out.messages[1]).toEqual(message);
    });

    it("survives response transform when no synthetic apply", () => {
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
              content: "Mixed",
              tool_calls: [
                {
                  id: "call_y",
                  type: "function",
                  function: { name: "ping", arguments: "{}" },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      };
      const out = transformResponse(resp, flags());
      expect(out).toEqual(resp);
      expect(out.choices[0].message.content).toBe("Mixed");
      expect(out.choices[0].message.tool_calls).toHaveLength(1);
    });
  });
});
