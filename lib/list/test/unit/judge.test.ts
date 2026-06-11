import { describe, it, expect, beforeEach } from "vitest";
import { createJudger } from "../../src/lib/judge.js";
import type { VoteOutcome } from "../../src/lib/polls-client.js";
import type { ListStore } from "../../src/lib/store.js";
import { createMemoryListStore } from "../_memory-store.js";
import { createFakePollsClient } from "../_fake-polls.js";

const SLUG = "topics";

async function seedListAndCandidate(store: ListStore) {
  await store.createList({
    slug: SLUG,
    title: "Topics",
    definition: "A topic is a thing worth tracking.",
    discovery: "Find emerging topics in domain X.",
    dedup: "Two topics match when …",
    removal: "Remove a topic when …",
  });
  const run = await store.insertRun({ slug: SLUG, trigger: "manual" });
  const candidate = await store.insertCandidate({
    slug: SLUG,
    runId: run.id,
    label: "Quantum Sensing",
    body: null,
    discoveredByModel: "fake-discovery",
    normalizedKey: "quantum sensing",
  });
  return { run, candidate };
}

function makeVote(
  model: string,
  verdict: "yes" | "no",
  confidence: number,
  reasoning = "fake reasoning",
): VoteOutcome {
  return {
    model,
    verdict,
    confidence,
    reasoning,
    inputTokens: 10,
    outputTokens: 20,
    latencyMs: 5,
    costUsd: 0,
  };
}

function makeJudger(store: ListStore, polls: ReturnType<typeof createFakePollsClient>) {
  return createJudger({
    store,
    polls,
    panelSize: 3,
    acceptThreshold: 0.7,
    positiveLimit: 8,
    negativeLimit: 4,
    charBudget: 2000,
  });
}

describe("judger.judge", () => {
  let store: ListStore;
  let polls: ReturnType<typeof createFakePollsClient>;

  beforeEach(() => {
    store = createMemoryListStore();
    polls = createFakePollsClient();
  });

  it("accepts a candidate on 3/3 yes votes with high avg confidence", async () => {
    const { candidate } = await seedListAndCandidate(store);
    polls.enqueueVotes([
      makeVote("m-a", "yes", 0.9),
      makeVote("m-b", "yes", 0.85),
      makeVote("m-c", "yes", 0.95),
    ]);
    const judger = makeJudger(store, polls);

    const outcome = await judger.judge({ slug: SLUG, candidateId: candidate.id });

    expect(outcome.ok).toBe(true);
    expect(outcome.decision).toBe("accept");
    expect(outcome.yesCount).toBe(3);
    expect(outcome.noCount).toBe(0);
    expect(outcome.promotedItemId).not.toBe(null);

    // Promoted item must exist and be 'confirmed'.
    const promoted = await store.getItem(SLUG, outcome.promotedItemId!);
    expect(promoted).not.toBe(null);
    expect(promoted!.status).toBe("confirmed");
    expect(promoted!.label).toBe("Quantum Sensing");

    // Candidate row carries the judgment.
    const after = await store.getCandidate(candidate.id);
    expect(after?.judgeDecision).toBe("accept");
    expect(after?.promotedItemId).toBe(outcome.promotedItemId);
  });

  it("escalates a 3/3 yes panel when avg confidence is below the threshold", async () => {
    const { candidate } = await seedListAndCandidate(store);
    polls.enqueueVotes([
      makeVote("m-a", "yes", 0.5),
      makeVote("m-b", "yes", 0.55),
      makeVote("m-c", "yes", 0.4),
    ]);
    const judger = makeJudger(store, polls);

    const outcome = await judger.judge({ slug: SLUG, candidateId: candidate.id });

    expect(outcome.ok).toBe(true);
    expect(outcome.decision).toBe("escalate");
    expect(outcome.yesCount).toBe(3);

    const promoted = await store.getItem(SLUG, outcome.promotedItemId!);
    expect(promoted?.status).toBe("pending");
  });

  it("escalates on 2/3 yes regardless of confidence", async () => {
    const { candidate } = await seedListAndCandidate(store);
    polls.enqueueVotes([
      makeVote("m-a", "yes", 0.95),
      makeVote("m-b", "yes", 0.95),
      makeVote("m-c", "no", 0.95),
    ]);
    const judger = makeJudger(store, polls);

    const outcome = await judger.judge({ slug: SLUG, candidateId: candidate.id });

    expect(outcome.ok).toBe(true);
    expect(outcome.decision).toBe("escalate");
    expect(outcome.yesCount).toBe(2);
    expect(outcome.noCount).toBe(1);

    const promoted = await store.getItem(SLUG, outcome.promotedItemId!);
    expect(promoted?.status).toBe("pending");
  });

  it("rejects on 1/3 yes", async () => {
    const { candidate } = await seedListAndCandidate(store);
    polls.enqueueVotes([
      makeVote("m-a", "yes", 0.9),
      makeVote("m-b", "no", 0.9),
      makeVote("m-c", "no", 0.9),
    ]);
    const judger = makeJudger(store, polls);

    const outcome = await judger.judge({ slug: SLUG, candidateId: candidate.id });

    expect(outcome.ok).toBe(true);
    expect(outcome.decision).toBe("reject");
    expect(outcome.yesCount).toBe(1);
    expect(outcome.noCount).toBe(2);

    const promoted = await store.getItem(SLUG, outcome.promotedItemId!);
    expect(promoted?.status).toBe("rejected");
  });

  it("rejects on 0/3 yes", async () => {
    const { candidate } = await seedListAndCandidate(store);
    polls.enqueueVotes([
      makeVote("m-a", "no", 0.9),
      makeVote("m-b", "no", 0.9),
      makeVote("m-c", "no", 0.9),
    ]);
    const judger = makeJudger(store, polls);

    const outcome = await judger.judge({ slug: SLUG, candidateId: candidate.id });

    expect(outcome.decision).toBe("reject");

    const promoted = await store.getItem(SLUG, outcome.promotedItemId!);
    expect(promoted?.status).toBe("rejected");
  });

  it("persists one votes row per surviving panel vote", async () => {
    const { candidate } = await seedListAndCandidate(store);
    polls.enqueueVotes([
      makeVote("m-a", "yes", 0.9, "first reason"),
      makeVote("m-b", "yes", 0.8, "second reason"),
      makeVote("m-c", "no", 0.6, "third reason"),
    ]);
    const judger = makeJudger(store, polls);

    await judger.judge({ slug: SLUG, candidateId: candidate.id });

    const voteRows = await store.listVotesByCandidate(candidate.id);
    expect(voteRows).toHaveLength(3);
    const byModel = new Map(voteRows.map((v) => [v.model, v]));
    expect(byModel.get("m-a")?.verdict).toBe("yes");
    expect(byModel.get("m-a")?.confidence).toBe(0.9);
    expect(byModel.get("m-a")?.reasoning).toBe("first reason");
    expect(byModel.get("m-c")?.verdict).toBe("no");
  });

  it("persists the candidate judgment on the candidate row", async () => {
    const { candidate } = await seedListAndCandidate(store);
    polls.enqueueVotes([
      makeVote("m-a", "yes", 0.9),
      makeVote("m-b", "yes", 0.8),
      makeVote("m-c", "yes", 0.95),
    ]);
    const judger = makeJudger(store, polls);

    const outcome = await judger.judge({ slug: SLUG, candidateId: candidate.id });

    const after = await store.getCandidate(candidate.id);
    expect(after?.judgeDecision).toBe(outcome.decision);
    expect(after?.judgeYesCount).toBe(3);
    expect(after?.judgeNoCount).toBe(0);
    expect(after?.judgeAvgConfidence).not.toBe(null);
    expect(after!.judgeAvgConfidence!).toBeCloseTo((0.9 + 0.8 + 0.95) / 3, 5);
    expect(after?.promotedItemId).toBe(outcome.promotedItemId);
  });
});
