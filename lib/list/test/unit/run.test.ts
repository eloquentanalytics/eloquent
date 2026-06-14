import { describe, it, expect, beforeEach } from "vitest";
import { createDeduper } from "../../src/lib/dedup.js";
import { createDiscoverer } from "../../src/lib/discover.js";
import { createJudger } from "../../src/lib/judge.js";
import { createRemovalSweeper } from "../../src/lib/remove.js";
import { createRunner } from "../../src/lib/run.js";
import type { VoteOutcome } from "../../src/lib/polls-client.js";
import type { ListStore } from "../../src/lib/store.js";
import { createMemoryListStore } from "../_memory-store.js";
import { createFakeJobsClient, createFakeJobs } from "../_fake-jobs.js";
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
  const complete = createFakeJobsClient();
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

  it("caps total dedup LLM pair calls at LIST_DEDUP_MAX_PAIRS per run, not candidates×maxPairsPerCandidate", async () => {
    // Scenario: 10 candidates each share a long substring with 3 confirmed
    // pool items, so the prefilter finds 3 survivors per candidate and
    // would trigger up to 3 pair calls each (min(3, maxPairsPerCandidate=5)).
    // Without a run-level budget: 6 candidates (the old slice) × 3 calls = 18.
    // With dedupMaxPairs=6 the run-level budget must stop after 6 total pair
    // calls across ALL candidates, not 6 candidates.
    await seedRunnableList(store);

    // Three confirmed items whose labels all share "widgetframe" (≥6 chars)
    // with every candidate label. Each candidate therefore gets 3 prefilter
    // survivors → up to 3 pair calls per candidate.
    await store.insertItem({ slug: SLUG, label: "widgetframe alpha version", status: "confirmed" });
    await store.insertItem({ slug: SLUG, label: "widgetframe beta version", status: "confirmed" });
    await store.insertItem({ slug: SLUG, label: "widgetframe gamma version", status: "confirmed" });

    // 10 discovered candidates, each containing "widgetframe" → overlaps
    // with all three pool items.
    const candidateLabels = Array.from({ length: 10 }, (_, i) => `widgetframe candidate ${i}`);
    const discoveredItems = candidateLabels.map((label) => ({
      label,
      body: null,
      source_url: null,
    }));

    // Separate complete clients for discovery vs dedup so we can count
    // dedup pair calls independently.
    const discoveryComplete = createFakeJobsClient();
    discoveryComplete.enqueue({ content: JSON.stringify(discoveredItems) });

    // Dedup client: always returns "not same" so there is no early
    // short-circuit duplicate — the run-level budget is the only stop.
    const dedupComplete = createFakeJobs({
      responses: [
        JSON.stringify({ same: false, confidence: 0.1, reasoning: "different" }),
      ],
    });

    const polls = createFakePollsClient();

    const discoverer = createDiscoverer({
      store,
      complete: discoveryComplete,
      model: "fake-discovery",
      positiveLimit: 8,
      negativeLimit: 4,
      charBudget: 2000,
    });
    // maxPairsPerCandidate=5: each candidate has 3 pool survivors, so each
    // would trigger min(3,5)=3 pair calls. Without the run-level budget the
    // old code (which slices by candidates, not pair calls) would process all
    // 6 candidate slots × 3 calls = 18 pair calls — well above DEDUP_MAX_PAIRS.
    const deduper = createDeduper({
      store,
      complete: dedupComplete,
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

    const DEDUP_MAX_PAIRS = 6;
    const runner = createRunner({
      store,
      discoverer,
      deduper,
      judger,
      remover,
      maxRunCostUsd: 100,
      dedupMaxPairs: DEDUP_MAX_PAIRS,
      judgeMaxCandidates: 20,
      removalBatchSize: 25,
    });

    await runner.run({
      slug: SLUG,
      trigger: "manual",
      includeRemovalSweep: false,
      maxCandidates: 20,
    });

    // With the fix: total dedup pair calls ≤ DEDUP_MAX_PAIRS (6).
    // On origin/main: the code slices the first 6 candidates; each triggers
    // 3 pair calls → 18 total. The assertion below would FAIL on origin/main.
    const dedupPairCallsMade = dedupComplete.callCount();
    expect(dedupPairCallsMade).toBeLessThanOrEqual(DEDUP_MAX_PAIRS);
  });
});
