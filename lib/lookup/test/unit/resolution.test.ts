import { describe, it, expect } from "vitest";
import { decay, hoursBetween, pickValue } from "../../src/resolution.js";
import type { Assessment, AssessmentSource } from "../../src/types.js";

const T0 = new Date("2026-06-01T00:00:00Z");
const hoursAfter = (h: number) => new Date(T0.getTime() + h * 3_600_000);

function mkAssessment(over: Partial<Assessment> & { id: string }): Assessment {
  return {
    id: over.id,
    key: "k",
    value: "1",
    confidence: 1,
    source: "llm" as AssessmentSource,
    model: "claude-sonnet-4",
    prompt: null,
    promptHash: null,
    reasoning: null,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    latencyMs: null,
    isOutlier: false,
    assessedAt: T0,
    createdAt: T0,
    ...over,
  };
}

describe("decay", () => {
  it("returns the raw confidence when halflife is null", () => {
    expect(decay(0.8, null, 24)).toBe(0.8);
    expect(decay(0.8, null, 10_000)).toBe(0.8);
  });

  it("returns the raw confidence when no time has elapsed", () => {
    expect(decay(0.8, 24, 0)).toBe(0.8);
    expect(decay(0.8, 24, -5)).toBe(0.8);
  });

  it("halves the confidence after one halflife", () => {
    expect(decay(0.8, 24, 24)).toBeCloseTo(0.4, 10);
  });

  it("quarters the confidence after two halflives", () => {
    expect(decay(1, 24, 48)).toBeCloseTo(0.25, 10);
  });

  it("matches the spec's worked examples", () => {
    expect(decay(1, 168, 24)).toBeCloseTo(0.9057, 3);
    expect(decay(1, 168, 168)).toBeCloseTo(0.5, 10);
    expect(decay(1, 720, 24)).toBeCloseTo(0.9772, 3);
    expect(decay(1, 720, 720)).toBeCloseTo(0.5, 10);
  });

  it("treats halflife of zero or negative as no decay", () => {
    expect(decay(0.8, 0, 24)).toBe(0.8);
    expect(decay(0.8, -10, 24)).toBe(0.8);
  });
});

describe("hoursBetween", () => {
  it("returns the difference in hours", () => {
    expect(hoursBetween(T0, hoursAfter(5))).toBe(5);
    expect(hoursBetween(T0, hoursAfter(0.5))).toBe(0.5);
  });

  it("returns negative when later is before earlier", () => {
    expect(hoursBetween(hoursAfter(5), T0)).toBe(-5);
  });
});

describe("pickValue - empty / no match", () => {
  it("returns null when there are no assessments", () => {
    expect(
      pickValue({
        assessments: [],
        halflifeHours: null,
        threshold: 0,
        now: T0,
      }),
    ).toBe(null);
  });

  it("returns null when no assessment clears the threshold", () => {
    const a = mkAssessment({ id: "a", confidence: 0.3 });
    expect(
      pickValue({
        assessments: [a],
        halflifeHours: null,
        threshold: 0.5,
        now: T0,
      }),
    ).toBe(null);
  });

  it("returns null when the only assessment is an outlier", () => {
    const a = mkAssessment({ id: "a", confidence: 1, isOutlier: true });
    expect(
      pickValue({
        assessments: [a],
        halflifeHours: null,
        threshold: 0,
        now: T0,
      }),
    ).toBe(null);
  });
});

describe("pickValue - newest-first walk", () => {
  it("picks the most recent assessment when threshold is 0", () => {
    const older = mkAssessment({
      id: "older",
      value: "8.0",
      confidence: 0.95,
      assessedAt: hoursAfter(0),
    });
    const newer = mkAssessment({
      id: "newer",
      value: "9.0",
      confidence: 0.5,
      assessedAt: hoursAfter(10),
    });
    const out = pickValue({
      assessments: [older, newer],
      halflifeHours: null,
      threshold: 0,
      now: hoursAfter(10),
    });
    expect(out?.assessment.id).toBe("newer");
    expect(out?.decayedConfidence).toBe(0.5);
  });

  it("skips the newest when its decayed confidence falls below the threshold", () => {
    const older = mkAssessment({
      id: "older",
      value: "8.0",
      confidence: 0.95,
      assessedAt: hoursAfter(0),
    });
    const newer = mkAssessment({
      id: "newer",
      value: "9.0",
      confidence: 0.3,
      assessedAt: hoursAfter(10),
    });
    const out = pickValue({
      assessments: [older, newer],
      halflifeHours: null,
      threshold: 0.5,
      now: hoursAfter(10),
    });
    expect(out?.assessment.id).toBe("older");
  });

  it("skips outliers regardless of confidence", () => {
    const outlier = mkAssessment({
      id: "outlier",
      value: "99",
      confidence: 1,
      isOutlier: true,
      assessedAt: hoursAfter(10),
    });
    const good = mkAssessment({
      id: "good",
      value: "8",
      confidence: 0.7,
      assessedAt: hoursAfter(5),
    });
    const out = pickValue({
      assessments: [outlier, good],
      halflifeHours: null,
      threshold: 0,
      now: hoursAfter(10),
    });
    expect(out?.assessment.id).toBe("good");
  });

  it("is order-independent in input (sorts internally by assessed_at desc)", () => {
    const older = mkAssessment({
      id: "older",
      value: "old",
      confidence: 1,
      assessedAt: hoursAfter(0),
    });
    const newer = mkAssessment({
      id: "newer",
      value: "new",
      confidence: 1,
      assessedAt: hoursAfter(10),
    });
    const a = pickValue({
      assessments: [older, newer],
      halflifeHours: null,
      threshold: 0,
      now: hoursAfter(10),
    });
    const b = pickValue({
      assessments: [newer, older],
      halflifeHours: null,
      threshold: 0,
      now: hoursAfter(10),
    });
    expect(a?.assessment.id).toBe("newer");
    expect(b?.assessment.id).toBe("newer");
  });
});

describe("pickValue - decay interaction", () => {
  it("applies decay before comparing to the threshold", () => {
    // raw 0.9, halflife 24h → at 24h it's 0.45.
    const a = mkAssessment({
      id: "a",
      confidence: 0.9,
      assessedAt: T0,
    });
    const passing = pickValue({
      assessments: [a],
      halflifeHours: 24,
      threshold: 0.4,
      now: hoursAfter(24),
    });
    expect(passing?.decayedConfidence).toBeCloseTo(0.45, 10);

    const failing = pickValue({
      assessments: [a],
      halflifeHours: 24,
      threshold: 0.5,
      now: hoursAfter(24),
    });
    expect(failing).toBe(null);
  });

  it("returns the raw confidence on the decayed result when halflife is null", () => {
    const a = mkAssessment({ id: "a", confidence: 0.7 });
    const out = pickValue({
      assessments: [a],
      halflifeHours: null,
      threshold: 0,
      now: hoursAfter(10_000),
    });
    expect(out?.decayedConfidence).toBe(0.7);
  });
});

describe("pickValue - sources are agnostic", () => {
  it("treats llm/manual/import symmetrically (only recency + confidence + outlier matter)", () => {
    const llm = mkAssessment({
      id: "llm",
      value: "llm-val",
      source: "llm",
      confidence: 0.9,
      assessedAt: hoursAfter(10),
    });
    const manual = mkAssessment({
      id: "manual",
      value: "manual-val",
      source: "manual",
      confidence: 1,
      assessedAt: hoursAfter(5),
    });
    const out = pickValue({
      assessments: [llm, manual],
      halflifeHours: null,
      threshold: 0,
      now: hoursAfter(10),
    });
    // Newest wins, regardless of source.
    expect(out?.assessment.id).toBe("llm");
  });
});
