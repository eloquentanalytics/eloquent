import type { JobsCallInput, JobsCallOutput, JobsClient } from "../src/lib/jobs-client.js";

export interface FakeJobsClient extends JobsClient {
  calls: JobsCallInput[];
  /** Replace the next response in the queue. */
  enqueue(response: Partial<JobsCallOutput> & { content: string }): void;
  /** Replace the next response with a throw. */
  enqueueError(message: string): void;
}

export function createFakeJobsClient(
  defaultContent = '{"value":"42","confidence":0.8,"reasoning":"because"}',
): FakeJobsClient {
  const calls: JobsCallInput[] = [];
  const queue: Array<{ ok: true; response: JobsCallOutput } | { ok: false; error: string }> = [];

  const client: FakeJobsClient = {
    calls,
    enqueue(response) {
      queue.push({
        ok: true,
        response: {
          content: response.content,
          inputTokens: response.inputTokens ?? 10,
          outputTokens: response.outputTokens ?? 20,
          latencyMs: response.latencyMs ?? 5,
          modelReported: response.modelReported ?? "fake-model",
        },
      });
    },
    enqueueError(message) {
      queue.push({ ok: false, error: message });
    },
    async chat(input) {
      calls.push(input);
      const next = queue.shift();
      if (next === undefined) {
        return {
          content: defaultContent,
          inputTokens: 10,
          outputTokens: 20,
          latencyMs: 5,
          modelReported: "fake-model",
        };
      }
      if (!next.ok) throw new Error(next.error);
      return next.response;
    },
  };
  return client;
}
