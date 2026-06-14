// Tests for the discovery phase (discover.ts).
// Verifies that the discovery user prompt includes the judge-rejected
// "do not propose" block with both label and reason (SPEC §4.1 step 1).

import { describe, it, expect } from "vitest";
import { createDiscoverer } from "../../src/lib/discover.js";
import { createMemoryListStore } from "../_memory-store.js";
import { createFakeJobsClient } from "../_fake-jobs.js";

const SLUG = "test-list";

async function seedList(store: ReturnType<typeof createMemoryListStore>) {
  await store.createList({
    slug: SLUG,
    title: "Test List",
    definition: "A test list.",
    discovery: "Find test items.",
    dedup: "They match when identical.",
    removal: "Remove when stale.",
  });
}

describe("discover: judge-rejected do-not-propose block", () => {
  it("includes judge-rejected candidates with reasons in the discovery user prompt", async () => {
    const store = createMemoryListStore();
    await seedList(store);

    // Seed a prior run so we can insert rejected candidates with votes.
    const run = await store.insertRun({ slug: SLUG, trigger: "manual" });

    // Insert two candidates that were judge-rejected.
    const candidateA = await store.insertCandidate({
      slug: SLUG,
      runId: run.id,
      label: "Rejected Alpha",
      discoveredByModel: "test-model",
      normalizedKey: "rejected alpha",
    });
    const candidateB = await store.insertCandidate({
      slug: SLUG,
      runId: run.id,
      label: "Rejected Beta",
      discoveredByModel: "test-model",
      normalizedKey: "rejected beta",
    });

    // Mark both candidates as judge-rejected.
    await store.updateCandidateJudgment(
      candidateA.id,
      "reject",
      0,
      3,
      0.9,
      null,
    );
    await store.updateCandidateJudgment(
      candidateB.id,
      "reject",
      0,
      3,
      0.85,
      null,
    );

    // Insert "no" votes with reasoning for each.
    await store.insertVote({
      candidateId: candidateA.id,
      model: "test-model",
      verdict: "no",
      confidence: 0.9,
      reasoning: "Not relevant to the list scope",
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0,
    });
    await store.insertVote({
      candidateId: candidateB.id,
      model: "test-model",
      verdict: "no",
      confidence: 0.85,
      reasoning: "Already covered by another entry",
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0,
    });

    // Set up a fake jobs client that captures the prompt and returns an
    // empty candidates array so discover.ts doesn't try to insert anything.
    const complete = createFakeJobsClient();
    complete.enqueue({ content: "[]" });

    const discoverer = createDiscoverer({
      store,
      complete,
      model: "fake-discovery",
      positiveLimit: 8,
      negativeLimit: 4,
      charBudget: 2000,
    });

    // Seed a new run for this discovery call.
    const discoverRun = await store.insertRun({ slug: SLUG, trigger: "manual" });

    await discoverer.discover({
      slug: SLUG,
      runId: discoverRun.id,
      maxCandidates: 20,
    });

    // The first (and only) jobs call is the discovery call.
    expect(complete.calls).toHaveLength(1);
    const userPrompt = complete.calls[0]!.userPrompt;

    // The prompt must contain the "Things the user has rejected" block.
    expect(userPrompt).toContain("Things the user has rejected (do not propose these):");

    // Both rejected labels must appear.
    expect(userPrompt).toContain("Rejected Alpha");
    expect(userPrompt).toContain("Rejected Beta");

    // The rejection reasons must also appear.
    expect(userPrompt).toContain("Not relevant to the list scope");
    expect(userPrompt).toContain("Already covered by another entry");
  });

  it("omits the rejected block when there are no judge-rejected candidates", async () => {
    const store = createMemoryListStore();
    await seedList(store);

    const complete = createFakeJobsClient();
    complete.enqueue({ content: "[]" });

    const discoverer = createDiscoverer({
      store,
      complete,
      model: "fake-discovery",
      positiveLimit: 8,
      negativeLimit: 4,
      charBudget: 2000,
    });

    const run = await store.insertRun({ slug: SLUG, trigger: "manual" });

    await discoverer.discover({
      slug: SLUG,
      runId: run.id,
      maxCandidates: 20,
    });

    expect(complete.calls).toHaveLength(1);
    const userPrompt = complete.calls[0]!.userPrompt;

    // Block should not appear when there are no rejections.
    expect(userPrompt).not.toContain("Things the user has rejected");
  });
});
