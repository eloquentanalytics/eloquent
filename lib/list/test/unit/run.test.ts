import { describe, it, expect, beforeEach } from "vitest";
import { createDeduper } from "../../src/lib/dedup.js";
import { createDiscoverer } from "../../src/lib/discover.js";
import { createJudger } from "../../src/lib/judge.js";
import { createRemovalSweeper } from "../../src/lib/remove.js";
import { createRunner } from "../../src/lib/run.js";
import type { VoteOutcome } from "../../src/lib/polls-client.js";
import type { ListStore } from "../../src/lib/store.js";
import { createMemoryListStore } from "../_memory-store.js";
import { createFakeCompleteClient } from "../_fake-complete.js";
import { createFakePollsClient } from "../_fake-polls.js";

const SLUG = "topics";

async function seedRunnableList(store: ListStore) {
  await store.createList({
    slug: SLUG,
    title: "Topics",
    definition: "A topic is a thing worth tracking.",
    discovery: "Find emerging topics.",
    dedup: "Two topics match when …",
    removal: "Remove a topic when …",
  });
}

function unanimousYes(): VoteOutcome[] {
  return ["m-a", "m-b", "m-c"].map((model) => ({
    model,
    verdict: "yes",
    confidence: 0.9,
    reasoning: "fake yes",
    inputTokens: 10,
    outputTokens: 20,
    latencyMs: 5,
    costUsd: 0,
  }));
}

function unanimousNo(): VoteOutcome[] {
  return ["m-a", "m-b", "m-c"].map((model) => ({
    model,
    verdict: "no",
    confidence: 0.9,
    reasoning: "fake no",
    inputTokens: 10,
    outputTokens: 20,
    latencyMs: 5,
    costUsd: 0,
  }));
}

interface BuildOpts {
  discoveryContent?: string;
  /** A `same/confidence` JSON per dedup pair call. */
  dedupResponses?: string[];
  /** Pre-queued vote panels, one per judge call. */
  judgePanels?: VoteOutcome[][];
}

function buildRunner(store: ListStore, opts: BuildOpts) {
  const complete = createFakeCompleteClient();
  // Discovery uses the queued content for its single call. If the test
  // didn't queue one, fall back to a default empty array so the test
  // stays deterministic.
  complete.enqueue({ content: opts.discoveryContent ?? "[]" });
  for (const dedupBody of opts.dedupResponses ?? []) {
    complete.enqueue({ content: dedupBody });
  }

  const polls = createFakePollsClient();
  for (const panel of opts.judgePanels ?? []) {
    polls.enqueueVotes(panel);
  }

  const discoverer = createDiscoverer({
    store,
    complete,
    model: "fake-discovery",
    positiveLimit: 8,
    negativeLimit: 4,
    charBudget: 2000,
  });
  const deduper = createDeduper({
    store,
    complete,
    model: "fake-dedup",
    confidenceThreshold: 0.7,
    maxPairsPerCandidate: 5,
  });
  const judger = createJudger({
    store,
    polls,
    panelSize: 3,
    acceptThreshold: 0.7,
    positiveLimit: 8,
    negativeLimit: 4,
    charBudget: 2000,
  });
  const remover = createRemovalSweeper({
    store,
    polls,
    panelSize: 3,
    acceptThreshold: 0.7,
  });

  const runner = createRunner({
    store,
    discoverer,
    deduper,
    judger,
    remover,
    maxRunCostUsd: 100,
    dedupMaxPairs: 20,
    judgeMaxCandidates: 20,
    removalBatchSize: 25,
  });

  return { runner, complete, polls };
}

describe("runner.run", () => {
  let store: ListStore;

  beforeEach(() => {
    store = createMemoryListStore();
  });

  it("counts discovered/deduped/accepted+pending+rejected for a happy-path run", async () => {
    await seedRunnableList(store);
    // Pre-seed two confirmed items so dedup has a non-empty pool. Their
    // labels overlap (>=6 char) with two of the discovered candidates,
    // so those two will be sent to dedup (as 'same:true') and bounce as
    // duplicates. Three other candidates will pass through to judging.
    await store.insertItem({
      slug: SLUG,
      label: "alpha overlap candidate name",
      status: "confirmed",
    });
    await store.insertItem({
      slug: SLUG,
      label: "beta overlap candidate name",
      status: "confirmed",
    });

    const discovered = [
      // First two share substrings with the seed labels → flagged as
      // duplicates.
      { label: "alpha overlap candidate name v2", body: null, source_url: null },
      { label: "beta overlap candidate name v2", body: null, source_url: null },
      // The next three are novel → all go to the judge.
      { label: "neutron sensing", body: null, source_url: null },
      { label: "photon optics", body: null, source_url: null },
      { label: "gravity waves", body: null, source_url: null },
    ];

    // Two duplicate-confirming pair calls + however many the prefilter
    // emits for the novel candidates (zero, given no key overlap).
    const dedupResponses = [
      JSON.stringify({ same: true, confidence: 0.95, reasoning: "match" }),
      JSON.stringify({ same: true, confidence: 0.95, reasoning: "match" }),
    ];

    // Three judge calls: accept, accept, reject.
    const judgePanels = [unanimousYes(), unanimousYes(), unanimousNo()];

    const { runner } = buildRunner(store, {
      discoveryContent: JSON.stringify(discovered),
      dedupResponses,
      judgePanels,
    });

    const result = await runner.run({
      slug: SLUG,
      trigger: "manual",
      includeRemovalSweep: false,
      maxCandidates: 20,
    });

    expect(result.error).toBe(null);
    expect(result.discovered).toBe(5);
    // 2 duplicates + 3 unique survivors all count as "deduped" (the
    // count is "candidates that finished the dedup phase").
    expect(result.deduped).toBe(5);
    expect(result.judgedAccepted).toBe(2);
    expect(result.judgedRejected).toBe(1);
    expect(result.judgedPending).toBe(0);
    expect(result.removed).toBe(0);
  });

  it("calls completeRun with the per-run totals on the runs row", async () => {
    await seedRunnableList(store);
    const discovered = [
      { label: "topic one", body: null, source_url: null },
      { label: "topic two", body: null, source_url: null },
    ];
    const judgePanels = [unanimousYes(), unanimousNo()];

    const { runner } = buildRunner(store, {
      discoveryContent: JSON.stringify(discovered),
      judgePanels,
    });

    const result = await runner.run({
      slug: SLUG,
      trigger: "manual",
      includeRemovalSweep: false,
      maxCandidates: 20,
    });

    // The runs row should carry the same totals as the result envelope.
    const runRow = await store.getRun(result.runId);
    expect(runRow).not.toBe(null);
    expect(runRow!.completedAt).not.toBe(null);
    expect(runRow!.discovered).toBe(result.discovered);
    expect(runRow!.deduped).toBe(result.deduped);
    expect(runRow!.judgedAccepted).toBe(result.judgedAccepted);
    expect(runRow!.judgedPending).toBe(result.judgedPending);
    expect(runRow!.judgedRejected).toBe(result.judgedRejected);
    expect(runRow!.removed).toBe(result.removed);
    expect(runRow!.costUsd).toBe(result.costUsd);
    expect(runRow!.error).toBe(null);
  });

  it("skips the removal sweep when includeRemovalSweep=false", async () => {
    await seedRunnableList(store);
    // Seed a confirmed item the sweep would otherwise consider.
    await store.insertItem({ slug: SLUG, label: "old item", status: "confirmed" });

    const { runner, polls } = buildRunner(store, {
      discoveryContent: "[]",
    });
    const before = polls.calls.length;

    const result = await runner.run({
      slug: SLUG,
      trigger: "manual",
      includeRemovalSweep: false,
      maxCandidates: 20,
    });

    expect(result.removed).toBe(0);
    // No polls calls at all (no judging happened and no removal sweep).
    expect(polls.calls.length).toBe(before);
  });

  it("keeps the run id stable across the orchestrator", async () => {
    await seedRunnableList(store);
    const { runner } = buildRunner(store, { discoveryContent: "[]" });

    const result = await runner.run({
      slug: SLUG,
      trigger: "manual",
      includeRemovalSweep: false,
      maxCandidates: 20,
    });

    expect(result.runId).toBeTruthy();
    // Exactly one runs row exists, and its id matches the result.
    const rows = await store.listRuns(SLUG, { limit: 10, offset: 0 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(result.runId);
  });
});
