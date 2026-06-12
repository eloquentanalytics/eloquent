import { describe, it, expect } from "vitest";
import { hashRequest } from "../../../src/jobs.js";
import type { ChatCompletionRequest } from "../../../src/types.js";

/**
 * §5.10 of lib/complete/spec/SPEC.md — `request_hash` is a sha256 over
 * the canonically-ordered request JSON. "Canonically ordered" means
 * key order does not affect the hash AT ANY NESTING DEPTH. The old
 * implementation passed `Object.keys(request).sort()` as the
 * JSON.stringify REPLACER (an allowlist of top-level keys), which only
 * sorted the top level and accidentally dropped any key absent from the
 * pre-sort snapshot. The fix recursively sorts every object's keys
 * before stringifying.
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
});
