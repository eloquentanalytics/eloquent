import type { CompleteCallInput, CompleteCallOutput, CompleteClient } from "../src/lib/complete-client.js";

export interface FakeCompleteClient extends CompleteClient {
  calls: CompleteCallInput[];
  /** Replace the next response in the queue. */
  enqueue(response: Partial<CompleteCallOutput> & { content: string }): void;
  /** Replace the next response with a throw. */
  enqueueError(message: string): void;
}

export function createFakeCompleteClient(
  defaultContent = '{"value":"42","confidence":0.8,"reasoning":"because"}',
): FakeCompleteClient {
  const calls: CompleteCallInput[] = [];
  const queue: Array<{ ok: true; response: CompleteCallOutput } | { ok: false; error: string }> = [];

  const client: FakeCompleteClient = {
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
