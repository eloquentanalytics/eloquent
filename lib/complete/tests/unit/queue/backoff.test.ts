import { describe, it, expect } from "vitest";
import { calculateBackoff } from "../../../src/queue/types.js";

const defaultConfig = {
  backoffBaseMs: 5_000,
  backoffMultiplier: 2,
  backoffCapMs: 24 * 60 * 60 * 1_000,
  jitterFactor: 0.25,
};

describe("calculateBackoff", () => {
  it("returns base delay for attempt 1 (no jitter)", () => {
    const delay = calculateBackoff(1, defaultConfig, () => 0.5);
    // 5000 * 2^0 * (1 + (0.5*2-1)*0.25) = 5000 * 1 * 1.0 = 5000
    expect(delay).toBe(5000);
  });

  it("doubles with each attempt", () => {
    const noJitter = () => 0.5; // yields jitter multiplier of 1.0
    const d1 = calculateBackoff(1, defaultConfig, noJitter);
    const d2 = calculateBackoff(2, defaultConfig, noJitter);
    const d3 = calculateBackoff(3, defaultConfig, noJitter);
    expect(d2).toBe(d1 * 2);
    expect(d3).toBe(d1 * 4);
  });

  it("caps at backoffCapMs", () => {
    const noJitter = () => 0.5;
    const delay = calculateBackoff(100, defaultConfig, noJitter);
    expect(delay).toBe(defaultConfig.backoffCapMs);
  });

  it("applies jitter within bounds", () => {
    // random=0 → jitter = 1 + (0*2-1)*0.25 = 1 - 0.25 = 0.75
    const low = calculateBackoff(1, defaultConfig, () => 0);
    expect(low).toBe(Math.round(5000 * 0.75));

    // random=1 → jitter = 1 + (1*2-1)*0.25 = 1 + 0.25 = 1.25
    const high = calculateBackoff(1, defaultConfig, () => 1);
    expect(high).toBe(Math.round(5000 * 1.25));
  });

  it("jitter stays within ±factor of base", () => {
    for (let i = 0; i < 100; i++) {
      const delay = calculateBackoff(1, defaultConfig);
      const base = defaultConfig.backoffBaseMs;
      expect(delay).toBeGreaterThanOrEqual(
        Math.round(base * (1 - defaultConfig.jitterFactor)),
      );
      expect(delay).toBeLessThanOrEqual(
        Math.round(base * (1 + defaultConfig.jitterFactor)),
      );
    }
  });
});
