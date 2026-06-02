import { describe, it, expect } from "vitest";
import { checkTermination } from "../../src/lib/dial/evaluate.js";

const options = ["Alpha", "Beta", "Gamma"];

function makeProposal(choice: string | null, inputTokens = 100, outputTokens = 50) {
  return {
    metaJson: choice ? { choice } : { toolCallFailed: true },
    numInputTokens: inputTokens,
    numOutputTokens: outputTokens,
  };
}

describe("checkTermination", () => {
  // ---- Mathematical lock ----

  it("mathematical lock: leader can't be caught", () => {
    // 10 for Alpha, 2 for Beta, 0 for Gamma, 3 remaining (total=15)
    const proposals = [
      ...Array(10).fill(null).map(() => makeProposal("Alpha")),
      ...Array(2).fill(null).map(() => makeProposal("Beta")),
    ];
    const result = checkTermination(proposals, options, 0.95, 100, 15);
    expect(result.shouldTerminate).toBe(true);
    expect(result.reason).toBe("mathematical_lock");
  });

  it("mathematical lock: NOT locked when remaining could catch leader", () => {
    // 5 for Alpha, 3 for Beta, 0 for Gamma, 5 remaining (total=13)
    const proposals = [
      ...Array(5).fill(null).map(() => makeProposal("Alpha")),
      ...Array(3).fill(null).map(() => makeProposal("Beta")),
    ];
    const result = checkTermination(proposals, options, 0.95, 100, 13);
    expect(result.shouldTerminate).toBe(false);
  });

  it("mathematical lock: exact margin equals remaining means NOT locked", () => {
    // 6 for Alpha, 3 for Beta, 3 remaining: gap=3, remaining=3, 6-3 <= 3 -> not locked
    const proposals = [
      ...Array(6).fill(null).map(() => makeProposal("Alpha")),
      ...Array(3).fill(null).map(() => makeProposal("Beta")),
    ];
    const result = checkTermination(proposals, options, 0.99, 100, 12);
    expect(result.shouldTerminate).toBe(false);
  });

  it("mathematical lock: margin exceeds remaining by 1", () => {
    // 7 for Alpha, 2 for Beta, 0 for Gamma, 2 remaining (total=11)
    // gap=5, remaining=2. 7-2=5 > 2, 7-0=7 > 2 -> locked
    const proposals = [
      ...Array(7).fill(null).map(() => makeProposal("Alpha")),
      ...Array(2).fill(null).map(() => makeProposal("Beta")),
    ];
    const result = checkTermination(proposals, options, 0.95, 100, 11);
    expect(result.shouldTerminate).toBe(true);
    expect(result.reason).toBe("mathematical_lock");
  });

  // ---- Confidence threshold ----

  it("confidence threshold met", () => {
    // 9 for Alpha, 2 for Beta, 0 for Gamma, 8 remaining (total=19)
    // Math lock check: gap = 9-2 = 7, remaining = 8, 7 <= 8 -> NOT locked
    // Confidence check: worst case share = 9 / (11 + 8) = 9/19 ≈ 0.473
    // With threshold 0.4, this should trigger confidence
    const proposals = [
      ...Array(9).fill(null).map(() => makeProposal("Alpha")),
      ...Array(2).fill(null).map(() => makeProposal("Beta")),
    ];
    const result = checkTermination(proposals, options, 0.4, 100, 19);
    expect(result.shouldTerminate).toBe(true);
    expect(result.reason).toBe("confidence");
  });

  it("confidence threshold NOT met", () => {
    // 6 for Alpha, 4 for Beta, 10 remaining (total=20)
    // worst case share = 6 / (10 + 10) = 6/20 = 0.3
    const proposals = [
      ...Array(6).fill(null).map(() => makeProposal("Alpha")),
      ...Array(4).fill(null).map(() => makeProposal("Beta")),
    ];
    const result = checkTermination(proposals, options, 0.5, 100, 20);
    expect(result.shouldTerminate).toBe(false);
  });

  // ---- Budget cap ----

  it("budget cap: no tie -> terminate", () => {
    // Each proposal costs estimateCost(100, 50) = 100/1000*0.003 + 50/1000*0.015 = 0.0003 + 0.00075 = 0.00105
    // 5 proposals ≈ 0.00525 cost. Set budget to 0.005.
    const proposals = [
      ...Array(3).fill(null).map(() => makeProposal("Alpha")),
      ...Array(2).fill(null).map(() => makeProposal("Beta")),
    ];
    const result = checkTermination(proposals, options, 0.99, 0.005, 100);
    expect(result.shouldTerminate).toBe(true);
    expect(result.reason).toBe("budget");
  });

  it("budget cap: tied -> allow one more", () => {
    // 2 for Alpha, 2 for Beta, budget exceeded, remaining > 0
    const proposals = [
      ...Array(2).fill(null).map(() => makeProposal("Alpha")),
      ...Array(2).fill(null).map(() => makeProposal("Beta")),
    ];
    const result = checkTermination(proposals, options, 0.99, 0.001, 100);
    // Should NOT terminate because tied and remaining > 0
    expect(result.shouldTerminate).toBe(false);
  });

  it("budget cap: tied with no remaining -> terminate", () => {
    // 2 for Alpha, 2 for Beta, budget exceeded, no remaining
    const proposals = [
      ...Array(2).fill(null).map(() => makeProposal("Alpha")),
      ...Array(2).fill(null).map(() => makeProposal("Beta")),
    ];
    const result = checkTermination(proposals, options, 0.99, 0.001, 4);
    expect(result.shouldTerminate).toBe(true);
    expect(result.reason).toBe("budget");
  });

  // ---- Edge cases ----

  it("zero valid votes: does not terminate", () => {
    const proposals = [
      makeProposal(null),
      makeProposal(null),
    ];
    const result = checkTermination(proposals, options, 0.5, 100, 10);
    expect(result.shouldTerminate).toBe(false);
    expect(result.reason).toBeNull();
  });

  it("single remaining model with clear leader", () => {
    // 5 for Alpha, 1 for Beta, 1 remaining (total=7)
    // gap=4, remaining=1 -> locked (5-1=4 > 1)
    const proposals = [
      ...Array(5).fill(null).map(() => makeProposal("Alpha")),
      makeProposal("Beta"),
    ];
    const result = checkTermination(proposals, options, 0.95, 100, 7);
    expect(result.shouldTerminate).toBe(true);
    expect(result.reason).toBe("mathematical_lock");
  });

  it("all votes for one option: mathematical lock", () => {
    // 10 for Alpha, 0 others, 3 remaining (total=13)
    // gap=10-0=10, remaining=3 -> 10 > 3 -> locked
    const proposals = Array(10).fill(null).map(() => makeProposal("Alpha"));
    const result = checkTermination(proposals, options, 0.95, 100, 13);
    expect(result.shouldTerminate).toBe(true);
    expect(result.reason).toBe("mathematical_lock");
  });

  it("no remaining models: roster exhausted (no early termination)", () => {
    // 3 for Alpha, 2 for Beta, 0 remaining (total=5)
    // Not mathematical lock (gap=1, remaining=0, but already at end)
    // Should not terminate via math lock (1 > 0 is true, so actually it IS locked)
    const proposals = [
      ...Array(3).fill(null).map(() => makeProposal("Alpha")),
      ...Array(2).fill(null).map(() => makeProposal("Beta")),
    ];
    const result = checkTermination(proposals, options, 0.99, 100, 5);
    // gap = 3-2 = 1, remaining = 0, 1 > 0 -> locked
    expect(result.shouldTerminate).toBe(true);
    expect(result.reason).toBe("mathematical_lock");
  });

  it("toolCallFailed votes are not counted", () => {
    // 3 valid for Alpha, 2 failed (toolCallFailed), 5 remaining (total=10)
    const proposals = [
      ...Array(3).fill(null).map(() => makeProposal("Alpha")),
      makeProposal(null), // toolCallFailed
      makeProposal(null), // toolCallFailed
    ];
    // validVotes=3, remaining=5, gap=3-0=3, remaining=5 -> 3 <= 5 -> not locked
    const result = checkTermination(proposals, options, 0.95, 100, 10);
    expect(result.shouldTerminate).toBe(false);
  });
});
