import type { JudgePromptInput, PollsClient, VoteOutcome } from "../src/lib/polls-client.js";

export interface FakePollsClient extends PollsClient {
  calls: JudgePromptInput[];
  /** Queue the next fanOut response. */
  enqueueVotes(votes: VoteOutcome[]): void;
  /**
   * Queue a "failure": the real polls client never throws — when every
   * model drops, fanOut returns an empty array. Replicate that here:
   * the next fanOut call returns [].
   */
  enqueueError(message: string): void;
}

/** Default panel for the synthetic "one yes vote per model" baseline. */
const DEFAULT_MODELS = ["fake-judge-a", "fake-judge-b", "fake-judge-c"];

function defaultPanel(): VoteOutcome[] {
  return DEFAULT_MODELS.map((model) => ({
    model,
    verdict: "yes" as const,
    confidence: 0.9,
    reasoning: "default fake yes",
    inputTokens: 10,
    outputTokens: 20,
    latencyMs: 5,
    costUsd: 0,
  }));
}

export function createFakePollsClient(): FakePollsClient {
  const calls: JudgePromptInput[] = [];
  const queue: VoteOutcome[][] = [];

  const client: FakePollsClient = {
    calls,
    enqueueVotes(votes) {
      queue.push(votes.map((v) => ({ ...v })));
    },
    enqueueError(_message) {
      // Match the real client's contract: total-panel failure surfaces
      // as an empty vote array, not a thrown error.
      queue.push([]);
    },
    async fanOut(input) {
      calls.push(input);
      const next = queue.shift();
      if (next === undefined) return defaultPanel();
      return next.map((v) => ({ ...v }));
    },
  };
  return client;
}
