import { describe, it, expect } from "vitest";
import {
  assembleExampleBlocks,
  type ExampleEntry,
} from "../../src/lib/example-block.js";

const POSITIVE_HEADER = "Examples that belong on the list:";
const NEGATIVE_HEADER = "Examples that do NOT belong on the list:";

function pos(label: string, reason: string | null = null): ExampleEntry {
  return { label, reason };
}

describe("assembleExampleBlocks", () => {
  it("respects positiveLimit and negativeLimit", () => {
    // Newest-first input.
    const positives = [pos("p1"), pos("p2"), pos("p3"), pos("p4")];
    const negatives = [pos("n1"), pos("n2"), pos("n3")];

    const out = assembleExampleBlocks({
      positiveExamples: positives,
      negativeExamples: negatives,
      positiveLimit: 2,
      negativeLimit: 1,
      charBudget: 10_000,
    });

    // Keeps the newest entries off the front of each array.
    expect(out.positives).toBe(
      `${POSITIVE_HEADER}\n- p1 — no reason given\n- p2 — no reason given`,
    );
    expect(out.negatives).toBe(`${NEGATIVE_HEADER}\n- n1 — no reason given`);
  });

  it("returns empty string for an empty section", () => {
    const out = assembleExampleBlocks({
      positiveExamples: [pos("p1")],
      negativeExamples: [],
      positiveLimit: 8,
      negativeLimit: 4,
      charBudget: 10_000,
    });
    expect(out.negatives).toBe("");
    expect(out.positives.length).toBeGreaterThan(0);

    const both = assembleExampleBlocks({
      positiveExamples: [],
      negativeExamples: [],
      positiveLimit: 8,
      negativeLimit: 4,
      charBudget: 10_000,
    });
    expect(both.positives).toBe("");
    expect(both.negatives).toBe("");
  });

  it("drops oldest entries when over charBudget, negatives first", () => {
    // Newest-first. Construct a budget that fits the headers + the
    // newest positive + one of the negatives, but not all four lines.
    const positives = [pos("p1"), pos("p2")];
    const negatives = [pos("n1"), pos("n2")];

    // Headers alone: 49 + 53 = 102. One " - x — no reason given" line
    // is 21 chars + newline. Budget that forces dropping two entries.
    const out = assembleExampleBlocks({
      positiveExamples: positives,
      negativeExamples: negatives,
      positiveLimit: 8,
      negativeLimit: 4,
      charBudget: 140,
    });

    // Newer entries survive in each block.
    expect(out.positives).toContain("- p1 — no reason given");
    expect(out.negatives === "" || out.negatives.includes("- n1 — no reason given")).toBe(
      true,
    );
    // The oldest negative is dropped before the oldest positive: at the
    // point of contention, negatives are shed first.
    expect(out.negatives.includes("- n2 — no reason given")).toBe(false);

    // Tight enough that only one block survives — negatives go first.
    const tight = assembleExampleBlocks({
      positiveExamples: [pos("p1")],
      negativeExamples: [pos("n1")],
      positiveLimit: 8,
      negativeLimit: 4,
      // Fits the positive block (49 + 1 + 21 = 71) but not the negative.
      charBudget: 80,
    });
    expect(tight.positives).toContain("- p1 — no reason given");
    expect(tight.negatives).toBe("");
  });

  it("formats each line as '- {label} — {reason or no reason given}'", () => {
    const out = assembleExampleBlocks({
      positiveExamples: [pos("Acme", "core example"), pos("Beta", null), pos("Gamma", "  ")],
      negativeExamples: [pos("Bad", "not a fit")],
      positiveLimit: 8,
      negativeLimit: 4,
      charBudget: 10_000,
    });

    expect(out.positives).toBe(
      `${POSITIVE_HEADER}\n` +
        `- Acme — core example\n` +
        `- Beta — no reason given\n` +
        `- Gamma — no reason given`,
    );
    expect(out.negatives).toBe(`${NEGATIVE_HEADER}\n- Bad — not a fit`);
  });

  it("uses the exact SPEC §5.2 header wording for each block", () => {
    const out = assembleExampleBlocks({
      positiveExamples: [pos("p1")],
      negativeExamples: [pos("n1")],
      positiveLimit: 8,
      negativeLimit: 4,
      charBudget: 10_000,
    });
    // Header must appear, followed by a single newline before the
    // first line — no leading or trailing whitespace.
    expect(out.positives.startsWith(`${POSITIVE_HEADER}\n`)).toBe(true);
    expect(out.negatives.startsWith(`${NEGATIVE_HEADER}\n`)).toBe(true);
    expect(out.positives.endsWith("\n")).toBe(false);
    expect(out.negatives.endsWith("\n")).toBe(false);
  });
});
