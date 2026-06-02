import { describe, it, expect } from "vitest";
import { handleChatCompletion, UnknownModelError, InvalidModelIdError, validateModelIdFormat } from "../../src/handler.js";
import type { HandlerDeps } from "../../src/handler.js";
import { ModelRegistry } from "../../src/registry.js";
import { IncompatibleRequestError } from "../../src/capabilities.js";
import { UpstreamError } from "../../src/upstream/errors.js";
import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  ModelProfile,
} from "../../src/types.js";
import type { SearchBackend } from "../../src/search/types.js";

const gptNano: ModelProfile = {
  model_id: "direct_openai::openai::openai::gpt-4.1-nano",
  provider_id: "openai",
  native: { tools: true },
};

const perplexity: ModelProfile = {
  model_id: "direct_perplexity::perplexity::perplexity::sonar-pro",
  provider_id: "perplexity",
  native: { search: true },
  required: { tools: false },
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
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
};

const noopSearch: SearchBackend = {
  async search() {
    return [];
  },
};

function makeDeps(
  profiles: ModelProfile[],
  fetchResponse?: Response,
): HandlerDeps {
  return {
    registry: new ModelRegistry(profiles),
    searchBackend: noopSearch,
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

function simpleRequest(model: string): ChatCompletionRequest {
  return {
    model,
    messages: [{ role: "user", content: "hi" }],
  };
}

describe("handleChatCompletion", () => {
  it("composes the pipeline end-to-end", async () => {
    const deps = makeDeps([gptNano]);
    const result = await handleChatCompletion(simpleRequest("direct_openai::openai::openai::gpt-4.1-nano"), deps);
    expect(result.id).toBe("chatcmpl-123");
    expect(result.choices[0].message.content).toBe("Hello!");
  });

  it("throws UnknownModelError for unknown model", async () => {
    const deps = makeDeps([gptNano]);
    await expect(
      handleChatCompletion(simpleRequest("direct_openai::openai::openai::no-such-model"), deps),
    ).rejects.toThrow(UnknownModelError);
  });

  it("throws IncompatibleRequestError for incompatible request", async () => {
    const deps = makeDeps([perplexity]);
    const request: ChatCompletionRequest = {
      model: "direct_perplexity::perplexity::perplexity::sonar-pro",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          type: "function",
          function: { name: "get_weather", parameters: {} },
        },
      ],
    };
    await expect(
      handleChatCompletion(request, deps),
    ).rejects.toThrow(IncompatibleRequestError);
  });

  it("throws UpstreamError on non-2xx upstream response", async () => {
    const errorBody = JSON.stringify({
      error: { message: "rate limited", type: "rate_limit_error" },
    });
    const deps = makeDeps(
      [gptNano],
      new Response(errorBody, { status: 429 }),
    );

    try {
      await handleChatCompletion(simpleRequest("direct_openai::openai::openai::gpt-4.1-nano"), deps);
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(UpstreamError);
      const ue = err as UpstreamError;
      expect(ue.status).toBe(429);
      expect(ue.envelope.error.type).toBe("rate_limit_error");
    }
  });

  it("passes authorization header to upstream", async () => {
    let capturedHeaders: Record<string, string> = {};
    const deps: HandlerDeps = {
      registry: new ModelRegistry([gptNano]),
      searchBackend: noopSearch,
      litellmBaseUrl: "http://localhost:4000",
      litellmApiKey: "my-secret-key",
      fetchImpl: async (_url, init) => {
        const headers = init?.headers as Record<string, string>;
        capturedHeaders = headers;
        return new Response(JSON.stringify(stubResponse), { status: 200 });
      },
    };
    await handleChatCompletion(simpleRequest("direct_openai::openai::openai::gpt-4.1-nano"), deps);
    expect(capturedHeaders["Authorization"]).toBe("Bearer my-secret-key");
  });

  it("injects extra_body: {} when not already set", async () => {
    let capturedBody: Record<string, unknown> = {};
    const deps: HandlerDeps = {
      registry: new ModelRegistry([gptNano]),
      searchBackend: noopSearch,
      litellmBaseUrl: "http://localhost:4000",
      litellmApiKey: "key",
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse(init?.body as string);
        return new Response(JSON.stringify(stubResponse), { status: 200 });
      },
    };
    await handleChatCompletion(simpleRequest("direct_openai::openai::openai::gpt-4.1-nano"), deps);
    expect(capturedBody.extra_body).toEqual({});
  });

  it("preserves caller-provided extra_body", async () => {
    let capturedBody: Record<string, unknown> = {};
    const deps: HandlerDeps = {
      registry: new ModelRegistry([gptNano]),
      searchBackend: noopSearch,
      litellmBaseUrl: "http://localhost:4000",
      litellmApiKey: "key",
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse(init?.body as string);
        return new Response(JSON.stringify(stubResponse), { status: 200 });
      },
    };
    const request: ChatCompletionRequest = {
      model: "direct_openai::openai::openai::gpt-4.1-nano",
      messages: [{ role: "user", content: "hi" }],
      extra_body: { custom_field: true },
    };
    await handleChatCompletion(request, deps);
    expect(capturedBody.extra_body).toEqual({ custom_field: true });
  });

  it("sends request to correct upstream URL", async () => {
    let capturedUrl = "";
    const deps: HandlerDeps = {
      registry: new ModelRegistry([gptNano]),
      searchBackend: noopSearch,
      litellmBaseUrl: "http://my-litellm:8080/",
      litellmApiKey: "key",
      fetchImpl: async (url) => {
        capturedUrl = url as string;
        return new Response(JSON.stringify(stubResponse), { status: 200 });
      },
    };
    await handleChatCompletion(simpleRequest("direct_openai::openai::openai::gpt-4.1-nano"), deps);
    expect(capturedUrl).toBe("http://my-litellm:8080/v1/chat/completions");
  });
});

describe("validateModelIdFormat", () => {
  it("rejects model ID with no separators", () => {
    expect(() => validateModelIdFormat("gpt-4o")).toThrow(InvalidModelIdError);
  });

  it("rejects model ID with only one separator", () => {
    expect(() => validateModelIdFormat("openai::gpt-4o")).toThrow(InvalidModelIdError);
  });

  it("rejects model ID with only two separators", () => {
    expect(() => validateModelIdFormat("openai::openai::gpt-4o")).toThrow(InvalidModelIdError);
  });

  it("rejects empty model ID", () => {
    expect(() => validateModelIdFormat("")).toThrow(InvalidModelIdError);
  });

  it("accepts valid four-part model ID", () => {
    expect(() => validateModelIdFormat("direct_openai::openai::openai::gpt-4o-2024-11-20")).not.toThrow();
  });

  it("accepts four-part ID with slashes in snapshot", () => {
    expect(() => validateModelIdFormat("openrouter::openrouter::meta::meta-llama/llama-3.3-70b-instruct:free")).not.toThrow();
  });
});
