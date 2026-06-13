import { describe, it, expect } from "vitest";
import { hashRequest } from "../../../src/jobs.js";
import type { ChatCompletionRequest } from "../../../src/types.js";

/**
 * §5.3.3 of lib/jobs/spec/SPEC.md — `request_hash` is a SHA-256 hex digest
 * of the canonically-ordered request JSON. "Canonically ordered" means
 * recursive deep key sort: object keys are sorted (Unicode code-point order)
 * at EVERY nesting depth; array element order is preserved as semantically
 * significant. The pre-fix implementation passed `Object.keys(request).sort()`
 * as JSON.stringify's REPLACER (an allowlist of top-level keys), which acted
 * at every nesting level and silently dropped all keys not present at the
 * top level — causing structurally different bodies to produce the same hash.
 * The fix recursively sorts every object's keys before stringifying (no
 * replacer argument, so no key is ever dropped).
 */
describe("hashRequest — canonical ordering (§5.10)", () => {
  it("produces the same hash regardless of TOP-LEVEL key order", () => {
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    } as unknown as ChatCompletionRequest;
    const b = {
      messages: [{ role: "user", content: "hi" }],
      model: "m",
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).toBe(hashRequest(b));
  });

  it("produces the same hash regardless of NESTED-OBJECT key order", () => {
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      web_search_options: { provider: "brave", max_results: 5 },
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      web_search_options: { max_results: 5, provider: "brave" },
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).toBe(hashRequest(b));
  });

  it("produces the same hash for deeply nested objects with permuted key order", () => {
    const a = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "hi",
          metadata: { lang: "en", region: "us", priority: 1 },
        },
      ],
    } as unknown as ChatCompletionRequest;
    const b = {
      messages: [
        {
          metadata: { priority: 1, region: "us", lang: "en" },
          content: "hi",
          role: "user",
        },
      ],
      model: "m",
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).toBe(hashRequest(b));
  });

  it("preserves array element order (arrays are NOT sorted)", () => {
    const a = {
      model: "m",
      messages: [
        { role: "user", content: "first" },
        { role: "user", content: "second" },
      ],
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [
        { role: "user", content: "second" },
        { role: "user", content: "first" },
      ],
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).not.toBe(hashRequest(b));
  });

  it("produces different hashes when nested VALUES differ (not just key order)", () => {
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      web_search_options: { provider: "brave", max_results: 5 },
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      web_search_options: { provider: "brave", max_results: 6 },
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).not.toBe(hashRequest(b));
  });

  it("treats keys present in only one body as a real difference (no allowlist truncation)", () => {
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      temperature: 0.7,
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).not.toBe(hashRequest(b));
  });

  it("hashes arrays of objects the same regardless of key order within each element", () => {
    // tools[] is the canonical real-world case: each tool definition is an object
    // with nested keys. Two clients encoding the same tool list with different
    // key ordering inside each tool object must produce the same request_hash.
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        { type: "function", function: { name: "search", description: "web search" } },
        { type: "function", function: { name: "calc", description: "calculator" } },
      ],
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        { function: { description: "web search", name: "search" }, type: "function" },
        { function: { description: "calculator", name: "calc" }, type: "function" },
      ],
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).toBe(hashRequest(b));
  });

  it("detects value differences inside arrays of objects (nested content is not dropped)", () => {
    // Regression guard for the pre-fix JSON.stringify replacer that used an
    // allowlist of top-level keys. That replacer silently dropped all nested
    // keys (including function.name inside tools[]), making structurally
    // different requests hash identically — a catastrophic idempotency collision.
    const a = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "alpha", description: "first" } }],
    } as unknown as ChatCompletionRequest;
    const b = {
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "beta", description: "second" } }],
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).not.toBe(hashRequest(b));
  });

  it("handles triple-level nesting: keys permuted at every level hash equally", () => {
    const a = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "hi",
          tool_calls: [
            {
              id: "tc1",
              type: "function",
              function: { name: "foo", arguments: '{"z":1,"a":2}' },
            },
          ],
        },
      ],
    } as unknown as ChatCompletionRequest;
    const b = {
      messages: [
        {
          tool_calls: [
            {
              function: { arguments: '{"z":1,"a":2}', name: "foo" },
              type: "function",
              id: "tc1",
            },
          ],
          content: "hi",
          role: "user",
        },
      ],
      model: "m",
    } as unknown as ChatCompletionRequest;
    expect(hashRequest(a)).toBe(hashRequest(b));
  });
});
