import { describe, it, expect } from "vitest";
import { createAssessor, parseAssessmentJson } from "../../src/lib/assess.js";
import { createFakeCompleteClient } from "../_fake-complete.js";
import { createMemoryKeyStore } from "../_memory-store.js";

describe("parseAssessmentJson", () => {
  it("parses a well-formed envelope", () => {
    const out = parseAssessmentJson('{"value":"8.86","confidence":0.82,"reasoning":"r"}');
    expect(out).toEqual({ value: "8.86", confidence: 0.82, reasoning: "r" });
  });

  it("tolerates a markdown code fence", () => {
    const wrapped = '```json\n{"value":"y","confidence":1,"reasoning":""}\n```';
    expect(parseAssessmentJson(wrapped)?.value).toBe("y");
  });

  it("returns null on invalid JSON", () => {
    expect(parseAssessmentJson("not json")).toBe(null);
  });

  it("returns null when fields are missing or out of range", () => {
    expect(parseAssessmentJson('{"value":"x"}')).toBe(null);
    expect(parseAssessmentJson('{"value":"x","confidence":2}')).toBe(null);
    expect(parseAssessmentJson('{"value":"","confidence":0.5}')).toBe(null);
    expect(parseAssessmentJson('{"value":1,"confidence":0.5}')).toBe(null);
  });

  it("treats missing reasoning as empty string", () => {
    const out = parseAssessmentJson('{"value":"y","confidence":0.5}');
    expect(out?.reasoning).toBe("");
  });
});

describe("createAssessor", () => {
  it("records the prompt, calls complete, parses, and inserts an LLM assessment", async () => {
    const store = createMemoryKeyStore();
    const complete = createFakeCompleteClient();
    const assessor = createAssessor({ store, complete });

    const result = await assessor.assess({
      key: "k",
      prompt: "What is the CPC?",
      model: "claude-sonnet-4",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.assessment.value).toBe("42");
    expect(result.assessment.confidence).toBe(0.8);
    expect(result.assessment.source).toBe("llm");
    expect(result.assessment.model).toBe("fake-model");
    expect(result.assessment.inputTokens).toBe(10);
    expect(result.assessment.outputTokens).toBe(20);
    expect(result.assessment.costUsd).toBe(0); // tokens-only; cost_usd left at 0

    // Prompt persisted exactly once with the right hash.
    const prompts = await store.listPrompts("k");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.prompt).toBe("What is the CPC?");

    // Key counters bumped.
    const k = await store.getKey("k");
    expect(k?.assessmentCount).toBe(1);
  });

  it("returns ok:false when complete throws (no rethrow)", async () => {
    const store = createMemoryKeyStore();
    const complete = createFakeCompleteClient();
    complete.enqueueError("upstream 503");
    const assessor = createAssessor({ store, complete });

    const result = await assessor.assess({
      key: "k",
      prompt: "p",
      model: "claude-sonnet-4",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("upstream 503");
    // Prompt is still recorded — we want the history even when the call fails.
    expect((await store.listPrompts("k")).length).toBe(1);
    // No assessment inserted on failure.
    expect((await store.listAssessments({ key: "k", limit: 10, offset: 0 })).length).toBe(0);
  });

  it("returns ok:false when complete returns garbage", async () => {
    const store = createMemoryKeyStore();
    const complete = createFakeCompleteClient();
    complete.enqueue({ content: "I think the answer is 42." });
    const assessor = createAssessor({ store, complete });

    const result = await assessor.assess({
      key: "k",
      prompt: "p",
      model: "claude-sonnet-4",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/JSON envelope/);
  });

  it("auto-flags an LLM numeric outlier against the existing history", async () => {
    const store = createMemoryKeyStore();
    await store.insertAssessment({ key: "k", value: "10", confidence: 1, source: "llm" });
    await store.insertAssessment({ key: "k", value: "11", confidence: 1, source: "llm" });
    await store.insertAssessment({ key: "k", value: "9", confidence: 1, source: "llm" });

    const complete = createFakeCompleteClient();
    complete.enqueue({
      content: '{"value":"10000","confidence":0.9,"reasoning":"r"}',
    });
    const assessor = createAssessor({ store, complete });

    const result = await assessor.assess({
      key: "k",
      prompt: "p",
      model: "claude-sonnet-4",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.assessment.isOutlier).toBe(true);
  });
});
