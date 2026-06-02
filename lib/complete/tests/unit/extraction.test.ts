import { describe, it, expect } from "vitest";
import { transformResponse } from "../../src/transform/response.js";
import type {
  CapabilityFlags,
  ChatCompletionResponse,
  ToolCall,
} from "../../src/types.js";

const SYNTH: CapabilityFlags = { search: false, reasoning: false, tools: true };

const wrap = (content: string): ChatCompletionResponse => ({
  id: "ext",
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

const extract = (content: string): ToolCall[] | undefined =>
  transformResponse(wrap(content), SYNTH).choices[0].message.tool_calls;

describe("extraction edge cases", () => {
  it("malformed JSON → no tool call, content unchanged", () => {
    const text =
      'Trying: <function_call>{"name": "x", "arguments": {bad json}</function_call>';
    const out = transformResponse(wrap(text), SYNTH);
    expect(out.choices[0].message.tool_calls).toBeUndefined();
    expect(out.choices[0].message.content).toBe(text);
  });

  it("nested braces in arguments are preserved across round-trip", () => {
    const args = { items: [1, { nested: { deep: true } }] };
    const text = `<function_call>${JSON.stringify({ name: "x", arguments: args })}</function_call>`;
    const calls = extract(text)!;
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].function.arguments)).toEqual(args);
  });

  it("multiple valid blocks → first only (G8)", () => {
    const text =
      `<function_call>{"name":"a","arguments":{}}</function_call> ` +
      `<function_call>{"name":"b","arguments":{}}</function_call> ` +
      `<function_call>{"name":"c","arguments":{}}</function_call>`;
    const calls = extract(text)!;
    expect(calls).toHaveLength(1);
    expect(calls[0].function.name).toBe("a");
  });

  it("block mid-prose is recognized", () => {
    const text =
      'Some prose. <function_call>{"name":"hi","arguments":{}}</function_call> Trailing.';
    const calls = extract(text)!;
    expect(calls).toHaveLength(1);
    expect(calls[0].function.name).toBe("hi");
  });

  it("block surrounded by code fences is recognized", () => {
    const text =
      "Here you go:\n```json\n" +
      `<function_call>{"name":"hi","arguments":{}}</function_call>` +
      "\n```";
    const calls = extract(text)!;
    expect(calls).toHaveLength(1);
  });

  it("missing arguments → defaults to '{}'", () => {
    const text = `<function_call>{"name":"hi"}</function_call>`;
    const calls = extract(text)!;
    expect(calls[0].function.arguments).toBe("{}");
  });

  it("arguments: null → '{}'", () => {
    const text = `<function_call>{"name":"hi","arguments":null}</function_call>`;
    const calls = extract(text)!;
    expect(calls[0].function.arguments).toBe("{}");
  });

  it("only-malformed input → no tool call", () => {
    const text = `<function_call>not json at all</function_call>`;
    const out = transformResponse(wrap(text), SYNTH);
    expect(out.choices[0].message.tool_calls).toBeUndefined();
  });

  it("missing 'name' field → block ignored", () => {
    const text = `<function_call>{"arguments": {"x": 1}}</function_call>`;
    const out = transformResponse(wrap(text), SYNTH);
    expect(out.choices[0].message.tool_calls).toBeUndefined();
  });

  it("synthetic ids are content-addressed and stable (G9)", () => {
    // Same (name, arguments) pair must hash to the same id across calls.
    const text = `<function_call>{"name":"a","arguments":{}}</function_call>`;
    const first = extract(text)!;
    const second = extract(text)!;
    expect(first[0].id).toMatch(/^call_synthetic_[a-f0-9]{12}$/);
    expect(first[0].id).toBe(second[0].id);

    // Different arguments → different id.
    const textB = `<function_call>{"name":"a","arguments":{"x":1}}</function_call>`;
    const other = extract(textB)!;
    expect(other[0].id).not.toBe(first[0].id);
  });

  it("plain string with no tags → no tool call, content unchanged", () => {
    const out = transformResponse(wrap("hello world"), SYNTH);
    expect(out.choices[0].message.tool_calls).toBeUndefined();
    expect(out.choices[0].message.content).toBe("hello world");
  });

  it("empty content → no tool call, no throw", () => {
    expect(() => transformResponse(wrap(""), SYNTH)).not.toThrow();
  });
});
