import { describe, it, expect } from "vitest";
import {
  POLL_QUESTION_MAX_LENGTH,
  parsePollInput,
  collectPollInputErrors,
  parseParsedPollQuestionOptions,
} from "../../src/lib/poll-validation.js";

describe("poll-validation", () => {
  it("parsePollInput rejects question over max length", () => {
    const q = "a".repeat(POLL_QUESTION_MAX_LENGTH + 1);
    const r = parsePollInput({ question: q, options: ["A", "B"] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("100000");
  });

  it("parsePollInput accepts question at max length", () => {
    const q = "a".repeat(POLL_QUESTION_MAX_LENGTH);
    const r = parsePollInput({ question: q, options: ["A", "B"] });
    expect(r.ok).toBe(true);
  });

  it("collectPollInputErrors lists max length error", () => {
    const q = "b".repeat(POLL_QUESTION_MAX_LENGTH + 1);
    const errs = collectPollInputErrors({ question: q, options: ["A", "B"] });
    expect(errs.some((e) => e.includes("100000"))).toBe(true);
  });

  it("parseParsedPollQuestionOptions matches parsePollInput", () => {
    const r = parseParsedPollQuestionOptions("x".repeat(11), ["A", "B"]);
    expect(r.ok).toBe(true);
  });
});
