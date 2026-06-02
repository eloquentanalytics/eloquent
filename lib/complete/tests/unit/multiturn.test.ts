import { describe, it, expect } from "vitest";
import {
  toolSingleRoundtripRequest,
} from "../fixtures/conversations/tool-single-roundtrip.js";
import {
  toolChainTwoCallsRequest,
} from "../fixtures/conversations/tool-chain-two-calls.js";
import { transformConversation } from "../../src/transform/conversation.js";
import { transformResponse } from "../../src/transform/response.js";
import { toolSingle } from "../fixtures/responses/synthetic/tool-single.js";
import type {
  CapabilityFlags,
  ChatCompletionResponse,
  ChatMessage,
} from "../../src/types.js";

/**
 * G9 — multi-turn synthetic tool follow-up.
 *
 * The conversation rewriter translates the OpenAI-native `role: "tool"` shape
 * into a prose envelope that a non-tool-native model can read, and the
 * response transformer mints content-addressed tool-call IDs so the envelope
 * round-trips cleanly across turns.
 */

const syntheticFlags: CapabilityFlags = {
  search: false,
  reasoning: false,
  tools: true,
};

const nativeFlags: CapabilityFlags = {
  search: false,
  reasoning: false,
  tools: false,
};

describe("multiturn — fixture sanity", () => {
  it("tool-single-roundtrip has the expected role sequence", () => {
    expect(toolSingleRoundtripRequest.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
    ]);
  });

  it("tool-chain-two-calls alternates tool_call / tool_result twice", () => {
    expect(toolChainTwoCallsRequest.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
      "tool",
      "user",
    ]);
  });
});

describe("multiturn — synthetic tool follow-up", () => {
  it("[G9] rewrites a role:tool message into a user/system convention the model can read", () => {
    const out = transformConversation(
      toolSingleRoundtripRequest,
      nativeFlags,
      syntheticFlags
    );

    expect(out.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "user",
    ]);

    const assistantContent = contentOf(out.messages[1]);
    expect(assistantContent).toContain(
      `<function_call>{"name":"get_weather"`
    );
    expect(assistantContent).toContain(`"location":"London"`);

    const toolResultContent = contentOf(out.messages[2]);
    expect(toolResultContent).toContain(
      `<function_result name="get_weather" id="call_round_001">`
    );
    expect(toolResultContent).toContain(`"tempC":12`);
    expect(toolResultContent).toContain(`</function_result>`);

    // Native dispatch must be a no-op.
    const native = transformConversation(
      toolSingleRoundtripRequest,
      { search: false, reasoning: false, tools: true },
      syntheticFlags
    );
    expect(native).toBe(toolSingleRoundtripRequest);
  });

  it("[G9] preserves stable, content-hash derived tool_call ids across turns", () => {
    const a = transformResponse(toolSingle, syntheticFlags);
    const b = transformResponse(cloneResponse(toolSingle), syntheticFlags);

    const idA = a.choices[0].message.tool_calls![0].id;
    const idB = b.choices[0].message.tool_calls![0].id;

    expect(idA).toBe(idB);
    expect(idA).toMatch(/^call_synthetic_[a-f0-9]{12}$/);
  });

  it("[G9] reuses prior tool_call ids when the same (name, arguments) pair recurs", () => {
    // Two responses that carry the same (name, arguments) pair.
    const first = transformResponse(toolSingle, syntheticFlags);
    const second = transformResponse(cloneResponse(toolSingle), syntheticFlags);

    const idFirst = first.choices[0].message.tool_calls![0].id;
    const idSecond = second.choices[0].message.tool_calls![0].id;
    expect(idSecond).toBe(idFirst);

    // A different arguments payload must produce a different id.
    const mutated = cloneResponse(toolSingle);
    mutated.choices[0].message.content = String(
      mutated.choices[0].message.content
    ).replace(`"London"`, `"Paris"`);
    const third = transformResponse(mutated, syntheticFlags);
    const idThird = third.choices[0].message.tool_calls![0].id;
    expect(idThird).not.toBe(idFirst);
    expect(idThird).toMatch(/^call_synthetic_[a-f0-9]{12}$/);
  });

  it("[G9] threads multi-step tool chains without re-wrapping the early <function_call> blocks", () => {
    const out = transformConversation(
      toolChainTwoCallsRequest,
      nativeFlags,
      syntheticFlags
    );

    expect(out.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
      "user",
    ]);

    const assistantOne = contentOf(out.messages[1]);
    const toolResultOne = contentOf(out.messages[2]);
    const assistantTwo = contentOf(out.messages[3]);
    const toolResultTwo = contentOf(out.messages[4]);

    // First tool call still emits search_flights only once.
    expect(assistantOne).toContain(`"name":"search_flights"`);
    expect(occurrences(assistantOne, `<function_call>`)).toBe(1);
    expect(toolResultOne).toContain(`<function_result name="search_flights"`);

    // Second tool call emits book_flight — once, not nested inside the
    // earlier <function_call> block.
    expect(assistantTwo).toContain(`"name":"book_flight"`);
    expect(occurrences(assistantTwo, `<function_call>`)).toBe(1);
    expect(assistantTwo).not.toContain(`search_flights`);
    expect(toolResultTwo).toContain(`<function_result name="book_flight"`);
    expect(toolResultTwo).toContain(`"booking_id":"BX-9911"`);
  });
});

function contentOf(msg: ChatMessage): string {
  if (typeof msg.content === "string") return msg.content;
  return msg.content.map((p) => p.text).join("");
}

function occurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1) {
    n++;
    i = haystack.indexOf(needle, i + needle.length);
  }
  return n;
}

function cloneResponse(r: ChatCompletionResponse): ChatCompletionResponse {
  return JSON.parse(JSON.stringify(r)) as ChatCompletionResponse;
}
