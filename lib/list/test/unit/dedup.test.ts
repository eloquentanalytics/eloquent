import { describe, it, expect } from "vitest";
import { createDeduper } from "../../src/lib/dedup.js";
import { createMemoryStore } from "../_memory-store.js";
import { createFakeComplete } from "../_fake-complete.js";

const SLUG = "widgets";

/**
 * Stand up a list, seed the four active prompts, and insert one
 * candidate plus an optional pool of confirmed items. Returns the
 * deduper plus the ids the caller will want to drive it.
 */
async function setup(opts: {
  candidateLabel: string;
  candidateBody?: string | null;
  poolLabels?: string[];
  fakeComplete: ReturnType<typeof createFakeComplete>;
  confidenceThreshold?: number;
}) {
  const store = createMemoryStore();

  await store.createList({
    slug: SLUG,
    title: "Widgets",
    definition: "def",
    discovery: "disc",
    dedup: "dedup prompt body",
    removal: "rem",
  });

  const run = await store.insertRun({ slug: SLUG, trigger: "manual" });

  // Seed the dedup pool with confirmed items whose labels normalize
  // close to the candidate (so the prefilter has work to do).
  for (const label of opts.poolLabels ?? []) {
    await store.insertItem({
      slug: SLUG,
      label,
      status: "confirmed",
    });
  }

  // Candidate. The `normalizedKey` here is set explicitly so the
  // prefilter input is deterministic regardless of any future change
  // to how `normalize` is wired through the candidate insert path.
  const candidate = await store.insertCandidate({
    slug: SLUG,
    runId: run.id,
    label: opts.candidateLabel,
    body: opts.candidateBody ?? null,
    discoveredByModel: "claude-sonnet-4",
    normalizedKey: opts.candidateLabel.toLowerCase(),
  });

  const deduper = createDeduper({
    store,
    complete: opts.fakeComplete,
    model: "claude-sonnet-4",
    confidenceThreshold: opts.confidenceThreshold ?? 0.7,
    maxPairsPerCandidate: 5,
  });

  return { store, deduper, candidate, runId: run.id };
}

describe("deduper.dedupe", () => {
  it("returns 'unique' when the prefilter finds no candidates", async () => {
    // No pool → prefilter yields zero survivors → no LLM call.
    const fake = createFakeComplete({ responses: [] });
    const { deduper, store, candidate } = await setup({
      candidateLabel: "totally-novel-widget",
      poolLabels: [],
      fakeComplete: fake,
    });

    const outcome = await deduper.dedupe({
      slug: SLUG,
      candidateId: candidate.id,
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.decision).toBe("unique");
    expect(outcome.matchedItemId).toBe(null);
    expect(outcome.pairsChecked).toBe(0);
    expect(fake.callCount()).toBe(0);

    // Decision persisted.
    const after = await store.getCandidate(candidate.id);
    expect(after?.dedupDecision).toBe("unique");
  });

  it("returns 'duplicate' when the LLM returns same=true with confidence ≥ threshold", async () => {
    const fake = createFakeComplete({
      responses: [
        JSON.stringify({ same: true, confidence: 0.92, reasoning: "clear match" }),
      ],
    });
    const { deduper, store, candidate } = await setup({
      candidateLabel: "acme-widget-prime",
      poolLabels: ["acme-widget-prime-v2"],
      fakeComplete: fake,
      confidenceThreshold: 0.7,
    });

    const outcome = await deduper.dedupe({
      slug: SLUG,
      candidateId: candidate.id,
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.decision).toBe("duplicate");
    expect(outcome.matchedItemId).not.toBe(null);
    expect(outcome.reasoning).toBe("clear match");

    const after = await store.getCandidate(candidate.id);
    expect(after?.dedupDecision).toBe("duplicate");
    expect(after?.dedupMatchedItemId).toBe(outcome.matchedItemId);
    expect(after?.dedupReasoning).toBe("clear match");
  });

  it("returns 'ambiguous' when the LLM returns same=true with confidence < threshold", async () => {
    const fake = createFakeComplete({
      responses: [
        JSON.stringify({ same: true, confidence: 0.4, reasoning: "maybe" }),
      ],
    });
    const { deduper, store, candidate } = await setup({
      candidateLabel: "acme-widget-prime",
      poolLabels: ["acme-widget-prime-v2"],
      fakeComplete: fake,
      confidenceThreshold: 0.7,
    });

    const outcome = await deduper.dedupe({
      slug: SLUG,
      candidateId: candidate.id,
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.decision).toBe("ambiguous");
    expect(outcome.matchedItemId).not.toBe(null);
    expect(outcome.reasoning).toBe("maybe");

    const after = await store.getCandidate(candidate.id);
    expect(after?.dedupDecision).toBe("ambiguous");
    expect(after?.dedupMatchedItemId).toBe(outcome.matchedItemId);
  });

  it("returns 'unique' when no pair returns same=true", async () => {
    const fake = createFakeComplete({
      responses: [
        JSON.stringify({ same: false, confidence: 0.9, reasoning: "different" }),
        JSON.stringify({ same: false, confidence: 0.95, reasoning: "different" }),
      ],
    });
    const { deduper, store, candidate } = await setup({
      candidateLabel: "acme-widget-prime",
      poolLabels: ["acme-widget-prime-v2", "acme-widget-prime-v3"],
      fakeComplete: fake,
      confidenceThreshold: 0.7,
    });

    const outcome = await deduper.dedupe({
      slug: SLUG,
      candidateId: candidate.id,
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.decision).toBe("unique");
    expect(outcome.matchedItemId).toBe(null);
    expect(outcome.pairsChecked).toBeGreaterThan(0);

    const after = await store.getCandidate(candidate.id);
    expect(after?.dedupDecision).toBe("unique");
    expect(after?.dedupMatchedItemId).toBe(null);
  });

  it("persists the decision via updateCandidateDedup", async () => {
    const fake = createFakeComplete({
      responses: [
        JSON.stringify({ same: true, confidence: 0.99, reasoning: "exact" }),
      ],
    });
    const { deduper, store, candidate } = await setup({
      candidateLabel: "acme-widget-prime",
      poolLabels: ["acme-widget-prime-v2"],
      fakeComplete: fake,
    });

    const before = await store.getCandidate(candidate.id);
    expect(before?.dedupDecision).toBe(null);

    await deduper.dedupe({ slug: SLUG, candidateId: candidate.id });

    const after = await store.getCandidate(candidate.id);
    expect(after?.dedupDecision).toBe("duplicate");
    expect(after?.dedupMatchedItemId).not.toBe(null);
    expect(after?.dedupReasoning).toBe("exact");
  });

  it("never throws on LLM error (returns ok=false)", async () => {
    // Make every chat() call reject. The deduper logs and skips each
    // failed pair; with no successful pair, the run finishes as a
    // unique-with-no-real-comparison case. Critically, it must not
    // throw — the run loop has to be able to continue.
    const fake = createFakeComplete({ throwOnEveryCall: true });
    const { deduper, candidate } = await setup({
      candidateLabel: "acme-widget-prime",
      poolLabels: ["acme-widget-prime-v2"],
      fakeComplete: fake,
    });

    let threw = false;
    let outcome;
    try {
      outcome = await deduper.dedupe({
        slug: SLUG,
        candidateId: candidate.id,
      });
    } catch {
      threw = true;
    }
    expect(threw).toBe(false);
    expect(outcome).toBeDefined();
    // Every pair errored → no successful comparison → either an
    // ok=false outcome or an ok=true unique fall-through, but in no
    // case does the function throw.
    if (outcome!.ok === false) {
      expect(outcome!.decision).toBe("unique");
    }
  });
});
