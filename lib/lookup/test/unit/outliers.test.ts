import { describe, it, expect } from "vitest";
import { detectNumericOutlier } from "../../src/outliers.js";

describe("detectNumericOutlier", () => {
  it("returns false for non-numeric values", () => {
    expect(detectNumericOutlier("yes", ["1", "2", "3"])).toBe(false);
  });

  it("returns false when fewer than 2 prior numeric values exist", () => {
    expect(detectNumericOutlier("100", [])).toBe(false);
    expect(detectNumericOutlier("100", ["1"])).toBe(false);
  });

  it("ignores non-numeric prior values when computing the distribution", () => {
    // "yes" is filtered out; priors collapse to ["1"] → fewer than 2 → false.
    expect(detectNumericOutlier("100", ["1", "yes"])).toBe(false);
    // "yes" is filtered out; priors collapse to ["1", "2"] → 1.5 is within 3σ.
    expect(detectNumericOutlier("1.5", ["1", "2", "yes"])).toBe(false);
  });

  it("flags values more than 3 stddev from the mean", () => {
    // Mean = 10, std ≈ 0, so anything != 10 is an outlier when std=0.
    const priors = ["10", "10", "10"];
    expect(detectNumericOutlier("10", priors)).toBe(false);
    expect(detectNumericOutlier("11", priors)).toBe(true);
  });

  it("does not flag values within 3 stddev", () => {
    // Mean = 10, std = sqrt(2/3) ≈ 0.816. 3σ ≈ 2.45.
    const priors = ["9", "10", "11"];
    expect(detectNumericOutlier("10", priors)).toBe(false);
    expect(detectNumericOutlier("12", priors)).toBe(false);
    expect(detectNumericOutlier("13", priors)).toBe(true);
  });

  it("treats both tails symmetrically", () => {
    const priors = ["100", "101", "99", "100"];
    expect(detectNumericOutlier("50", priors)).toBe(true);
    expect(detectNumericOutlier("150", priors)).toBe(true);
  });

  it("does not flag the prior mean itself", () => {
    expect(detectNumericOutlier("100", ["100", "100", "100"])).toBe(false);
  });
});
