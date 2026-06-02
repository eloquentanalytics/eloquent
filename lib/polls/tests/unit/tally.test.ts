import { describe, it, expect } from "vitest";
import { tallyFPTP, tallyVotes } from "../../src/lib/dial/tally.js";

describe("tallyFPTP", () => {
  const options = ["Yes", "No", "Maybe"];

  it("returns clear winner", () => {
    const votes = [
      { chosen_option: "Yes" },
      { chosen_option: "Yes" },
      { chosen_option: "No" },
    ];
    const result = tallyFPTP(votes, options);
    expect(result.poll_type).toBe("fptp");
    expect(result.winning_option).toBe("Yes");
    expect(result.is_tie).toBe(false);
    expect(result.tally).toEqual({ Yes: 2, No: 1, Maybe: 0 });
  });

  it("detects tie", () => {
    const votes = [
      { chosen_option: "Yes" },
      { chosen_option: "No" },
    ];
    const result = tallyFPTP(votes, options);
    expect(result.winning_option).toBeNull();
    expect(result.is_tie).toBe(true);
    expect(result.tally).toEqual({ Yes: 1, No: 1, Maybe: 0 });
  });

  it("handles no votes", () => {
    const result = tallyFPTP([], options);
    expect(result.winning_option).toBeNull();
    expect(result.is_tie).toBe(false);
    expect(result.tally).toEqual({ Yes: 0, No: 0, Maybe: 0 });
  });

  it("ignores invalid votes (null or not in options)", () => {
    const votes = [
      { chosen_option: null },
      { chosen_option: "Yes" },
      { chosen_option: "InvalidOption" },
    ];
    const result = tallyFPTP(votes, options);
    expect(result.winning_option).toBe("Yes");
    expect(result.is_tie).toBe(false);
    expect(result.tally).toEqual({ Yes: 1, No: 0, Maybe: 0 });
  });

  it("handles all null votes", () => {
    const votes = [
      { chosen_option: null },
      { chosen_option: null },
    ];
    const result = tallyFPTP(votes, options);
    expect(result.winning_option).toBeNull();
    expect(result.is_tie).toBe(false);
  });
});

describe("tallyVotes dispatcher", () => {
  it("dispatches fptp correctly", () => {
    const result = tallyVotes("fptp", [{ chosen_option: "A" }], ["A", "B"]);
    expect(result.poll_type).toBe("fptp");
    expect(result.winning_option).toBe("A");
  });

  it("throws for unknown poll type", () => {
    expect(() => tallyVotes("ranked", [], ["A"])).toThrow("Unknown poll type: ranked");
  });
});
