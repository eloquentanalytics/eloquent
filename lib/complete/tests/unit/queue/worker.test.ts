import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueueWorker } from "../../../src/queue/worker.js";
import type { QueueWorkerDeps } from "../../../src/queue/worker.js";
import type { RedisQueueClient } from "../../../src/queue/client.js";
import type { HandlerDeps } from "../../../src/handler.js";
import type { QueueJob } from "../../../src/queue/types.js";
import type { ChatCompletionResponse, ModelProfile } from "../../../src/types.js";
import { ModelRegistry } from "../../../src/registry.js";
import { UpstreamError } from "../../../src/upstream/errors.js";
import { InvalidModelIdError } from "../../../src/handler.js";

// --- Fixtures ---

const gptNano: ModelProfile = {
  model_id: "direct_openai::openai::openai::gpt-4.1-nano",
  provider_id: "openai",
  native: { tools: true },
};

const stubResponse: ChatCompletionResponse = {
  id: "chatcmpl-123",
  object: "chat.completion",
  created: 1700000000,
  model: "direct_openai::openai::openai::gpt-4.1-nano",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "Hello!" },
      finish_reason: "stop",
    },
  ],
};

function makeJob(overrides: Partial<QueueJob> = {}): QueueJob {
  return {
    id: "eq-test-1",
    status: "processing",
    model: "direct_openai::openai::openai::gpt-4.1-nano",
    request: {
      model: "direct_openai::openai::openai::gpt-4.1-nano",
      messages: [{ role: "user", content: "hi" }],
    },
    result: null,
    error: null,
    attempts: 0,
    maxAttempts: 10,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    nextAttemptAt: Date.now(),
    ...overrides,
  };
}

function makeHandlerDeps(
  fetchResponse?: Response,
): HandlerDeps {
  return {
    registry: new ModelRegistry([gptNano]),
    searchBackend: { search: async () => [] },
    litellmBaseUrl: "http://localhost:4000",
    litellmApiKey: "test-key",
    fetchImpl: async () =>
      fetchResponse ??
      new Response(JSON.stringify(stubResponse), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  };
}

function makeMockClient() {
  let dequeueCount = 0;
  const dequeueJobs: (QueueJob | null)[] = [];

  return {
    dequeueJobs,
    enqueue: vi.fn(),
    getJob: vi.fn(),
    dequeue: vi.fn(async () => {
      const job = dequeueJobs[dequeueCount] ?? null;
      dequeueCount++;
      return job;
    }),
    completeJob: vi.fn(),
    failJob: vi.fn(),
    requeueJob: vi.fn(),
    recoverStale: vi.fn(async () => []),
  } as unknown as ReturnType<typeof vi.fn> & RedisQueueClient & {
    dequeueJobs: (QueueJob | null)[];
    completeJob: ReturnType<typeof vi.fn>;
    failJob: ReturnType<typeof vi.fn>;
    requeueJob: ReturnType<typeof vi.fn>;
    recoverStale: ReturnType<typeof vi.fn>;
    dequeue: ReturnType<typeof vi.fn>;
  };
}

describe("QueueWorker", () => {
  it("dequeues and calls handler, then completes job", async () => {
    const mockClient = makeMockClient();
    const job = makeJob();
    mockClient.dequeueJobs.push(job, null);

    const worker = new QueueWorker({
      client: mockClient as any,
      handlerDeps: makeHandlerDeps(),
      config: { pollIntervalMs: 10 },
    });

    await worker.start();
    // Wait for one poll cycle
    await new Promise((r) => setTimeout(r, 50));
    await worker.stop();

    expect(mockClient.completeJob).toHaveBeenCalledWith(
      "eq-test-1",
      expect.objectContaining({ id: "chatcmpl-123" }),
    );
  });

  it("requeues on 429 with backoff", async () => {
    const mockClient = makeMockClient();
    const job = makeJob({ attempts: 0 });
    mockClient.dequeueJobs.push(job, null);

    const errorBody = JSON.stringify({
      error: { message: "rate limited", type: "rate_limit_error" },
    });

    const worker = new QueueWorker({
      client: mockClient as any,
      handlerDeps: makeHandlerDeps(
        new Response(errorBody, { status: 429 }),
      ),
      config: { pollIntervalMs: 10 },
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 50));
    await worker.stop();

    expect(mockClient.requeueJob).toHaveBeenCalledWith(
      "eq-test-1",
      expect.any(Number),
    );
  });

  it("fails immediately on 400 (non-retriable)", async () => {
    const mockClient = makeMockClient();
    const job = makeJob();
    mockClient.dequeueJobs.push(job, null);

    const errorBody = JSON.stringify({
      error: { message: "bad request", type: "invalid_request_error" },
    });

    const worker = new QueueWorker({
      client: mockClient as any,
      handlerDeps: makeHandlerDeps(
        new Response(errorBody, { status: 400 }),
      ),
      config: { pollIntervalMs: 10 },
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 50));
    await worker.stop();

    expect(mockClient.failJob).toHaveBeenCalledWith(
      "eq-test-1",
      expect.objectContaining({
        error: expect.objectContaining({ type: "invalid_request_error" }),
      }),
      expect.objectContaining({ trace: expect.any(Object) }),
    );
    expect(mockClient.requeueJob).not.toHaveBeenCalled();
  });

  it("fails when max attempts exhausted", async () => {
    const mockClient = makeMockClient();
    const job = makeJob({ attempts: 9, maxAttempts: 10 });
    mockClient.dequeueJobs.push(job, null);

    const errorBody = JSON.stringify({
      error: { message: "rate limited", type: "rate_limit_error" },
    });

    const worker = new QueueWorker({
      client: mockClient as any,
      handlerDeps: makeHandlerDeps(
        new Response(errorBody, { status: 429 }),
      ),
      config: { pollIntervalMs: 10 },
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 50));
    await worker.stop();

    expect(mockClient.failJob).toHaveBeenCalledWith(
      "eq-test-1",
      expect.objectContaining({
        error: expect.objectContaining({
          message: expect.stringContaining("after 10 attempts"),
        }),
      }),
      expect.objectContaining({ trace: expect.any(Object) }),
    );
  });

  it("respects max concurrency", async () => {
    const mockClient = makeMockClient();
    // Queue up more jobs than maxConcurrency
    for (let i = 0; i < 8; i++) {
      mockClient.dequeueJobs.push(makeJob({ id: `eq-test-${i}` }));
    }
    mockClient.dequeueJobs.push(null); // sentinel

    let maxConcurrent = 0;
    let current = 0;

    const worker = new QueueWorker({
      client: mockClient as any,
      handlerDeps: {
        ...makeHandlerDeps(),
        fetchImpl: async () => {
          current++;
          maxConcurrent = Math.max(maxConcurrent, current);
          await new Promise((r) => setTimeout(r, 30));
          current--;
          return new Response(JSON.stringify(stubResponse), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
      },
      config: { pollIntervalMs: 10, maxConcurrency: 5 },
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 200));
    await worker.stop();

    expect(maxConcurrent).toBeLessThanOrEqual(5);
  });

  it("calls recoverStale on start", async () => {
    const mockClient = makeMockClient();
    mockClient.dequeueJobs.push(null);

    const worker = new QueueWorker({
      client: mockClient as any,
      handlerDeps: makeHandlerDeps(),
      config: { pollIntervalMs: 10 },
    });

    await worker.start();
    await worker.stop();

    expect(mockClient.recoverStale).toHaveBeenCalled();
  });

  it("fails immediately on empty choices (400 from handler, non-retriable)", async () => {
    const mockClient = makeMockClient();
    const freeModel: ModelProfile = {
      model_id: "openrouter::openrouter::google::gemma-3-27b-it:free",
      provider_id: "openrouter",
      native: {},
    };
    const job = makeJob({
      attempts: 0,
      model: freeModel.model_id,
      request: {
        model: freeModel.model_id,
        messages: [{ role: "user", content: "hi" }],
      },
    });
    mockClient.dequeueJobs.push(job, null);

    // LiteLLM returns 200 with empty choices
    const emptyResponse = {
      id: "chatcmpl-empty",
      object: "chat.completion",
      created: 1714300000,
      model: freeModel.model_id,
      choices: [],
      usage: { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 },
    };

    const worker = new QueueWorker({
      client: mockClient as any,
      handlerDeps: {
        registry: new ModelRegistry([freeModel]),
        searchBackend: { search: async () => [] },
        litellmBaseUrl: "http://localhost:4000",
        litellmApiKey: "test-key",
        fetchImpl: async () =>
          new Response(JSON.stringify(emptyResponse), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      },
      config: { pollIntervalMs: 10 },
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 50));
    await worker.stop();

    // Should fail immediately (non-retriable), not requeue or complete
    expect(mockClient.failJob).toHaveBeenCalledWith(
      job.id,
      expect.objectContaining({
        error: expect.objectContaining({
          code: "empty_choices",
          message: "Upstream returned no choices",
        }),
      }),
      expect.objectContaining({ trace: expect.any(Object) }),
    );
    expect(mockClient.requeueJob).not.toHaveBeenCalled();
    expect(mockClient.completeJob).not.toHaveBeenCalled();
  });

  it("fails immediately on invalid model ID format (non-retriable)", async () => {
    const mockClient = makeMockClient();
    const job = makeJob({
      model: "bad-model-id",
      request: {
        model: "bad-model-id",
        messages: [{ role: "user", content: "hi" }],
      },
    });
    mockClient.dequeueJobs.push(job, null);

    const worker = new QueueWorker({
      client: mockClient as any,
      handlerDeps: makeHandlerDeps(),
      config: { pollIntervalMs: 10 },
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 50));
    await worker.stop();

    expect(mockClient.failJob).toHaveBeenCalledWith(
      "eq-test-1",
      expect.objectContaining({
        error: expect.objectContaining({
          message: expect.stringContaining("Invalid model ID format"),
        }),
      }),
      expect.objectContaining({ trace: expect.any(Object) }),
    );
    expect(mockClient.requeueJob).not.toHaveBeenCalled();
    expect(mockClient.completeJob).not.toHaveBeenCalled();
  });

  it("requeues on 500 server error", async () => {
    const mockClient = makeMockClient();
    const job = makeJob({ attempts: 0 });
    mockClient.dequeueJobs.push(job, null);

    const errorBody = JSON.stringify({
      error: { message: "internal error", type: "server_error" },
    });

    const worker = new QueueWorker({
      client: mockClient as any,
      handlerDeps: makeHandlerDeps(
        new Response(errorBody, { status: 500 }),
      ),
      config: { pollIntervalMs: 10 },
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 50));
    await worker.stop();

    expect(mockClient.requeueJob).toHaveBeenCalledWith(
      "eq-test-1",
      expect.any(Number),
    );
  });
});
