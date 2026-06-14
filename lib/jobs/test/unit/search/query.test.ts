import { describe, it, expect } from "vitest";
import { deriveQuery } from "../../../src/search/query.js";
import { allQueryFixtures } from "../../fixtures/search/queries.js";

describe("deriveQuery", () => {
  it("returns the last user message for a single-user request", () => {
    expect(deriveQuery(allQueryFixtures.singleUser)).toBe(
      "What is the capital of France?"
    );
  });

  it("returns the last user message in a multi-turn conversation", () => {
    expect(deriveQuery(allQueryFixtures.multiTurn)).toBe(
      "Latest news about the Paris Olympics"
    );
  });

  it("flattens array-form content", () => {
    expect(deriveQuery(allQueryFixtures.arrayContent)).toBe(
      "Please tell me about the weather in Tokyo today."
    );
  });

  it("returns empty string for empty user content", () => {
    expect(deriveQuery(allQueryFixtures.emptyUser)).toBe("");
  });

  it("returns empty string when there is no user message", () => {
    expect(deriveQuery(allQueryFixtures.noUser)).toBe("");
  });

  it("collapses whitespace", () => {
    expect(deriveQuery(allQueryFixtures.whitespace)).toBe(
      "what is the meaning of life?"
    );
  });

  it("truncates overlong input at a word boundary under 400 chars", () => {
    const q = deriveQuery(allQueryFixtures.overlong);
    expect(q.length).toBeLessThanOrEqual(400);
    expect(q.endsWith(" ")).toBe(false);
    // Must not end mid-word — the truncator cuts at a space.
    expect(/\sword$/.test(q) || q.startsWith("word")).toBe(true);
  });

  it("does not truncate when exactly at 400 chars", () => {
    const exact = "a".repeat(400);
    const req = {
      model: "m",
      messages: [{ role: "user" as const, content: exact }],
    };
    expect(deriveQuery(req)).toBe(exact);
  });
});
