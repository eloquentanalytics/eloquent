import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import OpenAI from "openai";
import { createApp } from "../../src/server.js";
import { ModelRegistry } from "../../src/registry.js";
import type { HandlerDeps } from "../../src/handler.js";
import type {
  ModelProfile,
  ChatCompletionResponse,
} from "../../src/types.js";
import type { SearchBackend } from "../../src/search/types.js";

// ---- Model Profiles ----

const gpt4oMini: ModelProfile = {
  model_id: "direct_openai::openai::openai::gpt-4o-mini",
  provider_id: "openai",
  native: { tools: true },
};

const llama3b: ModelProfile = {
  model_id: "openrouter::openrouter::meta::llama-3b",
  provider_id: "openrouter",
  native: {},
};

// ---- Test State ----

let server: ServerType;
let port: number;
let client: OpenAI;

/** Mutable handler for upstream LiteLLM calls — set per test. */
let upstreamHandler: (url: string, init: RequestInit) => Promise<Response>;

/** Bodies captured from upstream calls, reset per test. */
let capturedUpstreamBodies: unknown[];

const noopSearch: SearchBackend = { search: async () => [] };

// ---- Helpers ----

function setUpstream(response: ChatCompletionResponse, status = 200) {
  upstreamHandler = async (_url, init) => {
    if (init.body) capturedUpstreamBodies.push(JSON.parse(init.body as string));
    return new Response(JSON.stringify(response), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
}

function setUpstreamError(status: number, body: unknown) {
  upstreamHandler = async (_url, init) => {
    if (init.body) capturedUpstreamBodies.push(JSON.parse(init.body as string));
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
}

// ---- Canned LiteLLM Responses ----

const plainTextResponse: ChatCompletionResponse = {
  id: "chatcmpl-test-001",
  object: "chat.completion",
  created: 1710000000,
  model: "direct_openai::openai::openai::gpt-4o-mini",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: "Hello! How can I help you today?",
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
};

const nativeToolCallResponse: ChatCompletionResponse = {
  id: "chatcmpl-test-002",
  object: "chat.completion",
  created: 1710000001,
  model: "direct_openai::openai::openai::gpt-4o-mini",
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
              arguments: '{"location":"London"}',
            },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
  usage: { prompt_tokens: 25, completion_tokens: 14, total_tokens: 39 },
};

const syntheticToolCallResponse: ChatCompletionResponse = {
  id: "chatcmpl-test-003",
  object: "chat.completion",
  created: 1710000002,
  model: "openrouter::openrouter::meta::llama-3b",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content:
          "Let me check the weather for you.\n" +
          '<function_call>{"name": "get_weather", "arguments": {"location": "London"}}</function_call>',
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 50, completion_tokens: 30, total_tokens: 80 },
};

const multiTurnFinalResponse: ChatCompletionResponse = {
  id: "chatcmpl-test-004",
  object: "chat.completion",
  created: 1710000003,
  model: "direct_openai::openai::openai::gpt-4o-mini",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content:
          "The weather in London is currently 15°C with partly cloudy skies.",
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 },
};

const syntheticReasoningResponse: ChatCompletionResponse = {
  id: "chatcmpl-test-005",
  object: "chat.completion",
  created: 1710000004,
  model: "openrouter::openrouter::meta::llama-3b",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content:
          "<thinking>The user asked for the capital of France. " +
          "I know from my training data that Paris is the capital.</thinking>\n\n" +
          "The capital of France is Paris.",
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 30, completion_tokens: 40, total_tokens: 70 },
};

// ---- Setup / Teardown ----

beforeAll(() => {
  return new Promise<void>((resolve) => {
    const registry = new ModelRegistry([gpt4oMini, llama3b]);

    const deps: HandlerDeps = {
      registry,
      searchBackend: noopSearch,
      litellmBaseUrl: "http://litellm.mock",
      litellmApiKey: "sk-mock",
      fetchImpl: async (input, init) =>
        upstreamHandler(input as string, init!),
    };

    const app = createApp(deps);
    server = serve({ fetch: app.fetch, port: 0 }, (info) => {
      port = info.port;
      client = new OpenAI({
        baseURL: `http://localhost:${port}/v1`,
        apiKey: "test-key",
      });
      resolve();
    });
  });
});

afterAll(() => {
  server?.close();
});

beforeEach(() => {
  capturedUpstreamBodies = [];
});

// ---- Tests ----

describe("OpenAI SDK compatibility — real HTTP through the service", () => {
  it("1. basic chat completion returns a valid ChatCompletion object", async () => {
    setUpstream(plainTextResponse);

    const result = await client.chat.completions.create({
      model: "direct_openai::openai::openai::gpt-4o-mini",
      messages: [{ role: "user", content: "Hello" }],
    });

    expect(result.id).toBe("chatcmpl-test-001");
    expect(result.object).toBe("chat.completion");
    expect(result.model).toBe("direct_openai::openai::openai::gpt-4o-mini");
    expect(result.choices).toHaveLength(1);
    expect(result.choices[0].message.role).toBe("assistant");
    expect(result.choices[0].message.content).toBe(
      "Hello! How can I help you today?",
    );
    expect(result.choices[0].finish_reason).toBe("stop");
    expect(result.usage?.prompt_tokens).toBe(10);
    expect(result.usage?.completion_tokens).toBe(8);
    expect(result.usage?.total_tokens).toBe(18);
  });

  it("2. temperature and max_tokens are forwarded to the upstream", async () => {
    setUpstream(plainTextResponse);

    await client.chat.completions.create({
      model: "direct_openai::openai::openai::gpt-4o-mini",
      messages: [{ role: "user", content: "Hello" }],
      temperature: 0.3,
      max_tokens: 256,
    });

    expect(capturedUpstreamBodies).toHaveLength(1);
    const sent = capturedUpstreamBodies[0] as Record<string, unknown>;
    expect(sent.temperature).toBe(0.3);
    expect(sent.max_tokens).toBe(256);
  });

  it("3. native tool calling returns structured tool_calls", async () => {
    setUpstream(nativeToolCallResponse);

    const result = await client.chat.completions.create({
      model: "direct_openai::openai::openai::gpt-4o-mini",
      messages: [
        { role: "user", content: "What's the weather in London?" },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Get the current weather for a location",
            parameters: {
              type: "object",
              properties: {
                location: { type: "string", description: "City name" },
              },
              required: ["location"],
            },
          },
        },
      ],
    });

    expect(result.choices[0].finish_reason).toBe("tool_calls");
    const toolCalls = result.choices[0].message.tool_calls;
    expect(toolCalls).toBeDefined();
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls![0].function.name).toBe("get_weather");
    expect(JSON.parse(toolCalls![0].function.arguments)).toEqual({
      location: "London",
    });
  });

  it("4. synthetic tool calling extracts <function_call> blocks into tool_calls", async () => {
    setUpstream(syntheticToolCallResponse);

    const result = await client.chat.completions.create({
      model: "openrouter::openrouter::meta::llama-3b",
      messages: [
        { role: "user", content: "What's the weather in London?" },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Get the current weather",
            parameters: {
              type: "object",
              properties: { location: { type: "string" } },
            },
          },
        },
      ],
    });

    // Service should extract <function_call> into proper tool_calls
    expect(result.choices[0].finish_reason).toBe("tool_calls");
    const toolCalls = result.choices[0].message.tool_calls;
    expect(toolCalls).toBeDefined();
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls![0].function.name).toBe("get_weather");
    const args = JSON.parse(toolCalls![0].function.arguments);
    expect(args.location).toBe("London");
    // The <function_call> block should be stripped from content
    expect(result.choices[0].message.content).not.toContain("<function_call>");
  });

  it("5. multi-turn with tool results produces final assistant response", async () => {
    setUpstream(multiTurnFinalResponse);

    const result = await client.chat.completions.create({
      model: "direct_openai::openai::openai::gpt-4o-mini",
      messages: [
        { role: "user", content: "What's the weather in London?" },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: "call_abc123",
              type: "function" as const,
              function: {
                name: "get_weather",
                arguments: '{"location":"London"}',
              },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: "call_abc123",
          content: '{"temperature": 15, "condition": "partly cloudy"}',
        },
      ],
    });

    expect(result.choices[0].message.role).toBe("assistant");
    expect(result.choices[0].message.content).toContain("15°C");
    expect(result.choices[0].finish_reason).toBe("stop");
  });

  it("6. synthetic reasoning extracts <thinking> into reasoning_content", async () => {
    setUpstream(syntheticReasoningResponse);

    const result = await client.chat.completions.create({
      model: "openrouter::openrouter::meta::llama-3b",
      messages: [
        { role: "user", content: "What is the capital of France?" },
      ],
      // reasoning_effort is a standard OpenAI param for reasoning models
      // @ts-ignore — the SDK may not expose it for non-o-series models
      reasoning_effort: "medium",
    });

    // Content should not contain <thinking> block
    expect(result.choices[0].message.content).not.toContain("<thinking>");
    expect(result.choices[0].message.content).toBe(
      "The capital of France is Paris.",
    );
    // Reasoning should be extracted into a sidecar field
    const msg = result.choices[0].message as Record<string, unknown>;
    expect(msg.reasoning_content).toContain("capital of France");
  });

  it("7. unknown model returns NotFoundError with OpenAI error shape", async () => {
    try {
      await client.chat.completions.create({
        model: "direct_openai::openai::openai::nonexistent-model",
        messages: [{ role: "user", content: "Hello" }],
      });
      expect.unreachable("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(OpenAI.NotFoundError);
      const error = err as OpenAI.NotFoundError;
      expect(error.status).toBe(404);
      const body = (error as any).error as { message: string; type: string };
      expect(body.message).toContain("nonexistent-model");
      expect(body.message).toContain("not found");
      expect(body.type).toBe("invalid_request_error");
    }
  });

  it("8. upstream 500 error propagates as InternalServerError", async () => {
    setUpstreamError(500, {
      error: {
        message: "Internal server error from LiteLLM",
        type: "server_error",
        code: "internal_error",
        param: null,
      },
    });

    try {
      await client.chat.completions.create({
        model: "direct_openai::openai::openai::gpt-4o-mini",
        messages: [{ role: "user", content: "Hello" }],
      });
      expect.unreachable("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(OpenAI.InternalServerError);
      const error = err as OpenAI.InternalServerError;
      expect(error.status).toBe(500);
    }
  });
});
