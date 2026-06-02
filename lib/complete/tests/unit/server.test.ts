import { describe, it, expect } from "vitest";
import { createApp } from "../../src/server.js";
import { ModelRegistry } from "../../src/registry.js";
import type { HandlerDeps } from "../../src/handler.js";
import type {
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
  id: "chatcmpl-test",
  object: "chat.completion",
  created: 1700000000,
  model: "direct_openai::openai::openai::gpt-4.1-nano",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "Hi there!" },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
};

const noopSearch: SearchBackend = {
  async search() {
    return [];
  },
};

function makeDeps(fetchStatus = 200, fetchBody?: unknown): HandlerDeps {
  return {
    registry: new ModelRegistry([gptNano, perplexity]),
    searchBackend: noopSearch,
    litellmBaseUrl: "http://localhost:4000",
    litellmApiKey: "test-key",
    fetchImpl: async () =>
      new Response(JSON.stringify(fetchBody ?? stubResponse), {
        status: fetchStatus,
        headers: { "Content-Type": "application/json" },
      }),
  };
}

function postJson(app: ReturnType<typeof createApp>, body: unknown) {
  return app.request("/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Hono server", () => {
  it("POST /v1/chat/completions with valid body returns 200", async () => {
    const app = createApp(makeDeps());
    const res = await postJson(app, {
      model: "direct_openai::openai::openai::gpt-4.1-nano",
      messages: [{ role: "user", content: "hello" }],
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.id).toBe("chatcmpl-test");
    expect(json.choices[0].message.content).toBe("Hi there!");
  });

  it("missing model field returns 400 validation error", async () => {
    const app = createApp(makeDeps());
    const res = await postJson(app, {
      messages: [{ role: "user", content: "hello" }],
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toHaveProperty("error");
  });

  it("missing messages field returns 400 validation error", async () => {
    const app = createApp(makeDeps());
    const res = await postJson(app, {
      model: "direct_openai::openai::openai::gpt-4.1-nano",
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toHaveProperty("error");
  });

  it("unknown model returns 404 error envelope", async () => {
    const app = createApp(makeDeps());
    const res = await postJson(app, {
      model: "direct_openai::openai::openai::no-such-model",
      messages: [{ role: "user", content: "hello" }],
    });
    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.error.type).toBe("invalid_request_error");
    expect(json.error.message).toMatch(/not found/i);
    expect(json.error.message).toContain("no-such-model");
  });

  it("incompatible request returns 400 error envelope", async () => {
    const app = createApp(makeDeps());
    const res = await postJson(app, {
      model: "direct_perplexity::perplexity::perplexity::sonar-pro",
      messages: [{ role: "user", content: "hello" }],
      tools: [
        { type: "function", function: { name: "f", parameters: {} } },
      ],
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.type).toBe("invalid_request_error");
  });

  it("upstream error is forwarded with status", async () => {
    const deps = makeDeps(502, {
      error: { message: "bad gateway", type: "server_error" },
    });
    const app = createApp(deps);
    const res = await postJson(app, {
      model: "direct_openai::openai::openai::gpt-4.1-nano",
      messages: [{ role: "user", content: "hello" }],
    });
    expect(res.status).toBe(502);
    const json = await res.json();
    expect(json.error.message).toBe("bad gateway");
  });

  it("non-POST method returns 404", async () => {
    const app = createApp(makeDeps());
    const res = await app.request("/v1/chat/completions", {
      method: "GET",
    });
    expect(res.status).toBe(404);
  });

  it("error envelope has OpenAI shape", async () => {
    const app = createApp(makeDeps());
    const res = await postJson(app, {
      model: "direct_openai::openai::openai::no-such-model",
      messages: [{ role: "user", content: "hello" }],
    });
    const json = await res.json();
    expect(json).toHaveProperty("error");
    expect(json.error).toHaveProperty("message");
    expect(json.error).toHaveProperty("type");
    expect(typeof json.error.message).toBe("string");
    expect(typeof json.error.type).toBe("string");
  });

  it("passes through extra fields in request body", async () => {
    let capturedBody = "";
    const deps: HandlerDeps = {
      registry: new ModelRegistry([gptNano]),
      searchBackend: noopSearch,
      litellmBaseUrl: "http://localhost:4000",
      litellmApiKey: "key",
      fetchImpl: async (_url, init) => {
        capturedBody = init?.body as string;
        return new Response(JSON.stringify(stubResponse), { status: 200 });
      },
    };
    const app = createApp(deps);
    await postJson(app, {
      model: "direct_openai::openai::openai::gpt-4.1-nano",
      messages: [{ role: "user", content: "hello" }],
      custom_field: "should-survive",
    });
    const parsed = JSON.parse(capturedBody);
    expect(parsed.custom_field).toBe("should-survive");
  });
});
