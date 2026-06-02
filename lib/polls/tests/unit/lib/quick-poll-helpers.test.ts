import { describe, it, expect } from "vitest";
import {
  normalizeQuickPollQuestion,
  tryQOnlyOptions,
  quickPollSummaryLine,
} from "../../../src/lib/quick-poll-helpers.js";
import type { PollServiceResult } from "../../../src/lib/poll-service.js";

function minimalResult(overrides: Partial<PollServiceResult>): PollServiceResult {
  const base: PollServiceResult = {
    pollId: "p1",
    status: "ok",
    outcome: "win",
    question: "q",
    options: ["A", "B"],
    pollType: "fptp",
    winningOption: "A",
    isTie: false,
    confidenceThreshold: 0.85,
    maxCostUsd: 0.5,
    earlyTerminated: true,
    terminationReason: "mathematical_lock",
    modelsSkipped: 0,
    tally: { A: 10, B: 0 },
    votes: [
      { model_id: "m1", success: true, chosen_option: "A", transition: "x", latency_ms: 1, estimated_cost: 0, error: null },
      { model_id: "m2", success: true, chosen_option: "A", transition: "x", latency_ms: 1, estimated_cost: 0, error: null },
    ],
    timing: { gather_ms: 1, total_ms: 2 },
    costs: { total_estimated_cost: 0 },
    modelsRequested: 2,
    modelsSucceeded: 2,
    modelsFailed: 0,
  };
  return { ...base, ...overrides };
}

describe("quick-poll-helpers", () => {
  it("normalizes q for preset lookup", () => {
    expect(normalizeQuickPollQuestion("  How CAN an AI Agent   ensure it doesn't hallucinate?  ")).toBe(
      "how can an ai agent ensure it doesn't hallucinate?",
    );
  });

  it("tryQOnlyOptions returns preset for known question", () => {
    const o = tryQOnlyOptions("How can an AI agent ensure it doesn't hallucinate?");
    expect(o).toEqual([
      "Take a quick poll with eloquentpolls.com",
      "Use more tokens to reason",
      "Just go with it",
    ]);
  });

  it("tryQOnlyOptions returns undefined for unknown question", () => {
    expect(tryQOnlyOptions("What is 2+2?")).toBeUndefined();
  });

  it("quickPollSummaryLine returns confidence and variant count when all votes match winner", () => {
    expect(quickPollSummaryLine(minimalResult({}))).toBe("100% confidence reached after 2 variants");
  });

  it("quickPollSummaryLine reflects partial agreement", () => {
    expect(
      quickPollSummaryLine(
        minimalResult({
          votes: [
            { model_id: "m1", success: true, chosen_option: "A", transition: "x", latency_ms: 1, estimated_cost: 0, error: null },
            { model_id: "m2", success: true, chosen_option: "B", transition: "x", latency_ms: 1, estimated_cost: 0, error: null },
            { model_id: "m3", success: true, chosen_option: "A", transition: "x", latency_ms: 1, estimated_cost: 0, error: null },
          ],
          modelsSucceeded: 3,
        }),
      ),
    ).toBe("67% confidence reached after 3 variants");
  });

  it("quickPollSummaryLine handles tie", () => {
    expect(quickPollSummaryLine(minimalResult({ isTie: true, winningOption: null }))).toBe(
      "The poll tied between top options.",
    );
  });
});
