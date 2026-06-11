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

export interface FakeCompleteOptions {
  /** Sequence of response contents (one per chat() call). Extra calls reuse the last response. */
  responses?: string[];
  /** When true, every chat() call rejects with an Error. */
  throwOnEveryCall?: boolean;
}

export interface FakeComplete extends CompleteClient {
  calls: CompleteCallInput[];
  callCount(): number;
}

/**
 * Declarative variant of the fake: pre-stage a sequence of responses or
 * force every call to throw. Useful for tests where each call's response
 * is known up-front (e.g. dedup's pairwise compares). Complements
 * `createFakeCompleteClient` (queue-based, push-style).
 */
export function createFakeComplete(opts: FakeCompleteOptions = {}): FakeComplete {
  const calls: CompleteCallInput[] = [];
  const responses = opts.responses ?? [];
  let index = 0;

  return {
    calls,
    callCount() {
      return calls.length;
    },
    async chat(input) {
      calls.push(input);
      if (opts.throwOnEveryCall) {
        throw new Error("fake-complete: throwOnEveryCall");
      }
      const content =
        index < responses.length
          ? responses[index++]!
          : (responses[responses.length - 1] ?? '{"same":false,"confidence":0,"reasoning":""}');
      return {
        content,
        inputTokens: 10,
        outputTokens: 20,
        latencyMs: 5,
        modelReported: "fake-model",
      };
    },
  };
}
