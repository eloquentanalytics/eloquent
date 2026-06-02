import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import Redis from "ioredis";
import { OpenAPIHono } from "@hono/zod-openapi";
import { RedisQueueClient } from "../../../src/queue/client.js";
import { QueueWorker } from "../../../src/queue/worker.js";
import { registerQueueRoutes } from "../../../src/queue/routes.js";
import { ModelRegistry } from "../../../src/registry.js";
import type { HandlerDeps } from "../../../src/handler.js";
import type { ChatCompletionRequest, ChatCompletionResponse, ModelProfile } from "../../../src/types.js";

const REDIS_URL = process.env.REDIS_URL;

const gptNano: ModelProfile = {
  model_id: "gpt-4.1-nano",
  provider_id: "openai",
  native: { tools: true },
};

const o4mini: ModelProfile = {
  model_id: "o4-mini",
  provider_id: "openai",
  native: { reasoning: true, tools: true },
  required: { reasoning: true },
};

const llama3b: ModelProfile = {
  model_id: "llama-3b",
  provider_id: "meta",
  native: {},
};

const searchOnly: ModelProfile = {
  model_id: "search-only",
  provider_id: "test",
  native: { search: true },
  required: { tools: false },
};

const testRegistry = new ModelRegistry([gptNano, o4mini, llama3b, searchOnly]);

const stubResponse: ChatCompletionResponse = {
  id: "chatcmpl-integ",
  object: "chat.completion",
  created: 1700000000,
  model: "gpt-4.1-nano",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "Integration!" },
      finish_reason: "stop",
    },
  ],
};

describe.skipIf(!REDIS_URL)("Queue Redis Integration", () => {
  let redis: Redis;
  let client: RedisQueueClient;

  beforeAll(() => {
    redis = new Redis(REDIS_URL!);
  });

  afterAll(async () => {
    await redis.quit();
  });

  beforeEach(async () => {
    // Clean up queue keys
    const keys = await redis.keys("eq:*");
    if (keys.length > 0) {
      await redis.del(...keys);
    }
    client = new RedisQueueClient(redis as any);
  });

  it("full round-trip: enqueue → worker processes → poll returns 200", async () => {
    const handlerDeps: HandlerDeps = {
      registry: new ModelRegistry([gptNano]),
      searchBackend: { search: async () => [] },
      litellmBaseUrl: "http://localhost:4000",
      litellmApiKey: "test-key",
      fetchImpl: async () =>
        new Response(JSON.stringify(stubResponse), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    };

    // Set up routes
    const app = new OpenAPIHono();
    registerQueueRoutes(app, { client, registry: testRegistry });

    // Enqueue via HTTP
    const enqueueRes = await app.request("/v1/queue/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-nano",
        messages: [{ role: "user", content: "hello" }],
      }),
    });

    expect(enqueueRes.status).toBe(202);
    const enqueueJson = await enqueueRes.json() as any;
    expect(enqueueJson.object).toBe("chat.completion.queued");
    const statusUrl = enqueueJson.status_url as string;

    // Start worker
    const worker = new QueueWorker({
      client,
      handlerDeps,
      config: { pollIntervalMs: 50 },
    });
    await worker.start();

    // Poll until complete
    let result: any;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const pollRes = await app.request(statusUrl, { method: "GET" });
      if (pollRes.status === 200) {
        result = await pollRes.json();
        break;
      }
    }

    await worker.stop();

    expect(result).toBeDefined();
    expect(result.id).toBe("chatcmpl-integ");
    expect(result.choices[0].message.content).toBe("Integration!");
  });

  it("retry flow: 429 then 200 → eventual completion", async () => {
    let callCount = 0;
    const handlerDeps: HandlerDeps = {
      registry: new ModelRegistry([gptNano]),
      searchBackend: { search: async () => [] },
      litellmBaseUrl: "http://localhost:4000",
      litellmApiKey: "test-key",
      fetchImpl: async () => {
        callCount++;
        if (callCount <= 1) {
          return new Response(
            JSON.stringify({
              error: { message: "rate limited", type: "rate_limit_error" },
            }),
            { status: 429 },
          );
        }
        return new Response(JSON.stringify(stubResponse), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    };

    const app = new OpenAPIHono();
    registerQueueRoutes(app, { client, registry: testRegistry });

    const enqueueRes = await app.request("/v1/queue/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-nano",
        messages: [{ role: "user", content: "hello" }],
      }),
    });

    const enqueueJson = await enqueueRes.json() as any;
    const statusUrl = enqueueJson.status_url as string;

    // Use very short backoff for testing
    const worker = new QueueWorker({
      client,
      handlerDeps,
      config: {
        pollIntervalMs: 50,
        backoffBaseMs: 50,
        backoffMultiplier: 1,
        jitterFactor: 0,
      },
    });
    await worker.start();

    let result: any;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const pollRes = await app.request(statusUrl, { method: "GET" });
      if (pollRes.status === 200) {
        result = await pollRes.json();
        break;
      }
    }

    await worker.stop();

    expect(callCount).toBeGreaterThanOrEqual(2);
    expect(result).toBeDefined();
    expect(result.id).toBe("chatcmpl-integ");
  });

  it("enqueue with unknown model → 404, job NOT created", async () => {
    const app = new OpenAPIHono();
    registerQueueRoutes(app, { client, registry: testRegistry });

    const res = await app.request("/v1/queue/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "nonexistent-model",
        messages: [{ role: "user", content: "hello" }],
      }),
    });

    expect(res.status).toBe(404);
    const body = (await res.json()) as any;
    expect(body.error.message).toContain("nonexistent-model");

    // Verify no job was created
    const keys = await redis.keys("eq:job:*");
    expect(keys.length).toBe(0);
  });

  // --- End-to-end pipeline tests ---

  it("e2e: native tools request preserves tool_calls in response", async () => {
    const upstreamResponse: ChatCompletionResponse = {
      id: "chatcmpl-tools",
      object: "chat.completion",
      created: 1700000000,
      model: "gpt-4.1-nano",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_abc123",
                type: "function",
                function: {
                  name: "get_weather",
                  arguments: '{"location":"Paris"}',
                },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    };

    let capturedBody: ChatCompletionRequest | null = null;
    const handlerDeps: HandlerDeps = {
      registry: testRegistry,
      searchBackend: { search: async () => [] },
      litellmBaseUrl: "http://localhost:4000",
      litellmApiKey: "test-key",
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse((init as any).body);
        return new Response(JSON.stringify(upstreamResponse), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    };

    const app = new OpenAPIHono();
    registerQueueRoutes(app, { client, registry: testRegistry });

    const enqueueRes = await app.request("/v1/queue/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-nano",
        messages: [{ role: "user", content: "What's the weather in Paris?" }],
        tools: [
          {
            type: "function",
            function: {
              name: "get_weather",
              parameters: { type: "object", properties: { location: { type: "string" } } },
            },
          },
        ],
      }),
    });

    expect(enqueueRes.status).toBe(202);
    const { status_url } = await enqueueRes.json() as any;

    const worker = new QueueWorker({
      client,
      handlerDeps,
      config: { pollIntervalMs: 50 },
    });
    await worker.start();

    let result: any;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const pollRes = await app.request(status_url, { method: "GET" });
      if (pollRes.status === 200) {
        result = await pollRes.json();
        break;
      }
    }
    await worker.stop();

    expect(result).toBeDefined();
    // Native tools: tools forwarded to upstream as-is
    expect(capturedBody!.tools).toBeDefined();
    expect(capturedBody!.tools![0]).toMatchObject({ type: "function" });
    // Response preserved with tool_calls
    expect(result.choices[0].message.tool_calls).toHaveLength(1);
    expect(result.choices[0].message.tool_calls[0].function.name).toBe("get_weather");
    expect(result.choices[0].finish_reason).toBe("tool_calls");
  });

  it("e2e: synthetic tools on non-native model transforms request and response", async () => {
    // llama-3b has no native tools — the pipeline should inject tool schemas
    // into the system prompt and reconstruct <function_call> blocks in response
    const upstreamResponse: ChatCompletionResponse = {
      id: "chatcmpl-synth-tools",
      object: "chat.completion",
      created: 1700000000,
      model: "llama-3b",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              'I\'ll check the weather.\n<function_call>{"name": "get_weather", "arguments": {"location": "Paris"}}</function_call>',
          },
          finish_reason: "stop",
        },
      ],
    };

    let capturedBody: ChatCompletionRequest | null = null;
    const handlerDeps: HandlerDeps = {
      registry: testRegistry,
      searchBackend: { search: async () => [] },
      litellmBaseUrl: "http://localhost:4000",
      litellmApiKey: "test-key",
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse((init as any).body);
        return new Response(JSON.stringify(upstreamResponse), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    };

    const app = new OpenAPIHono();
    registerQueueRoutes(app, { client, registry: testRegistry });

    const enqueueRes = await app.request("/v1/queue/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "llama-3b",
        messages: [{ role: "user", content: "What's the weather in Paris?" }],
        tools: [
          {
            type: "function",
            function: {
              name: "get_weather",
              description: "Get current weather",
              parameters: { type: "object", properties: { location: { type: "string" } } },
            },
          },
        ],
      }),
    });

    expect(enqueueRes.status).toBe(202);
    const { status_url } = await enqueueRes.json() as any;

    const worker = new QueueWorker({
      client,
      handlerDeps,
      config: { pollIntervalMs: 50 },
    });
    await worker.start();

    let result: any;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const pollRes = await app.request(status_url, { method: "GET" });
      if (pollRes.status === 200) {
        result = await pollRes.json();
        break;
      }
    }
    await worker.stop();

    expect(result).toBeDefined();
    // Synthetic tools: tools stripped from upstream request, injected into system prompt
    expect(capturedBody!.tools).toBeUndefined();
    const systemMsg = capturedBody!.messages.find((m: any) => m.role === "system");
    expect(systemMsg).toBeDefined();
    expect(systemMsg!.content).toContain("get_weather");
    // Response: <function_call> reconstructed into tool_calls
    expect(result.choices[0].message.tool_calls).toHaveLength(1);
    expect(result.choices[0].message.tool_calls[0].function.name).toBe("get_weather");
    expect(result.choices[0].finish_reason).toBe("tool_calls");
    // The <function_call> block itself is stripped from content
    expect(result.choices[0].message.content).not.toContain("<function_call>");
  });

  it("e2e: synthetic reasoning injects thinking prompt and extracts reasoning_content", async () => {
    // llama-3b has no native reasoning — the pipeline should add step-by-step
    // instructions and extract <thinking> blocks from the response
    const upstreamResponse: ChatCompletionResponse = {
      id: "chatcmpl-synth-reason",
      object: "chat.completion",
      created: 1700000000,
      model: "llama-3b",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              "<thinking>The user wants 2+2. That's 4.</thinking>\nThe answer is 4.",
          },
          finish_reason: "stop",
        },
      ],
    };

    let capturedBody: ChatCompletionRequest | null = null;
    const handlerDeps: HandlerDeps = {
      registry: testRegistry,
      searchBackend: { search: async () => [] },
      litellmBaseUrl: "http://localhost:4000",
      litellmApiKey: "test-key",
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse((init as any).body);
        return new Response(JSON.stringify(upstreamResponse), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    };

    const app = new OpenAPIHono();
    registerQueueRoutes(app, { client, registry: testRegistry });

    const enqueueRes = await app.request("/v1/queue/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "llama-3b",
        messages: [{ role: "user", content: "What is 2+2?" }],
        reasoning_effort: "medium",
      }),
    });

    expect(enqueueRes.status).toBe(202);
    const { status_url } = await enqueueRes.json() as any;

    const worker = new QueueWorker({
      client,
      handlerDeps,
      config: { pollIntervalMs: 50 },
    });
    await worker.start();

    let result: any;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const pollRes = await app.request(status_url, { method: "GET" });
      if (pollRes.status === 200) {
        result = await pollRes.json();
        break;
      }
    }
    await worker.stop();

    expect(result).toBeDefined();
    // Synthetic reasoning: reasoning_effort removed, step-by-step instruction appended
    expect(capturedBody!.reasoning_effort).toBeUndefined();
    const lastUserMsg = [...capturedBody!.messages].reverse().find((m: any) => m.role === "user");
    expect(lastUserMsg!.content).toContain("think step by step");
    // Response: <thinking> extracted into reasoning_content, stripped from content
    expect(result.choices[0].message.reasoning_content).toBe(
      "The user wants 2+2. That's 4.",
    );
    expect(result.choices[0].message.content).not.toContain("<thinking>");
    expect(result.choices[0].message.content).toContain("The answer is 4.");
  });

  it("e2e: upstream 400 → worker fails job → poll returns 422", async () => {
    const handlerDeps: HandlerDeps = {
      registry: testRegistry,
      searchBackend: { search: async () => [] },
      litellmBaseUrl: "http://localhost:4000",
      litellmApiKey: "test-key",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: {
              message: "Invalid request: temperature out of range",
              type: "invalid_request_error",
            },
          }),
          { status: 400 },
        ),
    };

    const app = new OpenAPIHono();
    registerQueueRoutes(app, { client, registry: testRegistry });

    const enqueueRes = await app.request("/v1/queue/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-nano",
        messages: [{ role: "user", content: "hello" }],
      }),
    });

    expect(enqueueRes.status).toBe(202);
    const { status_url } = await enqueueRes.json() as any;

    const worker = new QueueWorker({
      client,
      handlerDeps,
      config: { pollIntervalMs: 50 },
    });
    await worker.start();

    let failResult: any;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const pollRes = await app.request(status_url, { method: "GET" });
      if (pollRes.status === 422) {
        failResult = await pollRes.json();
        break;
      }
    }
    await worker.stop();

    expect(failResult).toBeDefined();
    expect(failResult.error.message).toContain("temperature out of range");
    expect(failResult.error.type).toBe("invalid_request_error");
  });

  it("e2e: multiple concurrent jobs all complete", async () => {
    let callCount = 0;
    const handlerDeps: HandlerDeps = {
      registry: testRegistry,
      searchBackend: { search: async () => [] },
      litellmBaseUrl: "http://localhost:4000",
      litellmApiKey: "test-key",
      fetchImpl: async () => {
        callCount++;
        // Small delay to exercise concurrency
        await new Promise((r) => setTimeout(r, 30));
        return new Response(
          JSON.stringify({
            ...stubResponse,
            id: `chatcmpl-batch-${callCount}`,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    };

    const app = new OpenAPIHono();
    registerQueueRoutes(app, { client, registry: testRegistry });

    // Enqueue 3 jobs
    const statusUrls: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await app.request("/v1/queue/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-4.1-nano",
          messages: [{ role: "user", content: `hello ${i}` }],
        }),
      });
      expect(res.status).toBe(202);
      const json = await res.json() as any;
      statusUrls.push(json.status_url);
    }

    const worker = new QueueWorker({
      client,
      handlerDeps,
      config: { pollIntervalMs: 50, maxConcurrency: 3 },
    });
    await worker.start();

    // Poll all 3 until complete
    const results: any[] = [null, null, null];
    for (let tick = 0; tick < 30; tick++) {
      await new Promise((r) => setTimeout(r, 100));
      for (let j = 0; j < 3; j++) {
        if (results[j]) continue;
        const pollRes = await app.request(statusUrls[j], { method: "GET" });
        if (pollRes.status === 200) {
          results[j] = await pollRes.json();
        }
      }
      if (results.every(Boolean)) break;
    }
    await worker.stop();

    expect(results[0]).toBeDefined();
    expect(results[1]).toBeDefined();
    expect(results[2]).toBeDefined();
    expect(callCount).toBe(3);
  });

  // --- Validation gate tests ---

  it("enqueue with incompatible capabilities → 400, job NOT created", async () => {
    const app = new OpenAPIHono();
    registerQueueRoutes(app, { client, registry: testRegistry });

    const res = await app.request("/v1/queue/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "search-only",
        messages: [{ role: "user", content: "hello" }],
        tools: [
          {
            type: "function",
            function: {
              name: "get_weather",
              parameters: { type: "object", properties: {} },
            },
          },
        ],
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error.message).toContain("tools");

    // Verify no job was created
    const keys = await redis.keys("eq:job:*");
    expect(keys.length).toBe(0);
  });
});
