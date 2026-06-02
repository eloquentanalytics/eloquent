import { describe, it, expect } from "vitest";
import { createApp } from "../../../src/server.js";
import { ModelRegistry } from "../../../src/registry.js";
import type { HandlerDeps } from "../../../src/handler.js";
import type {
  ChatCompletionResponse,
  ModelProfile,
} from "../../../src/types.js";
import type { SearchBackend } from "../../../src/search/types.js";
import type { KeyStore } from "../../../src/auth/store.js";
import { generateKey, hashKey } from "../../../src/auth/keys.js";

const MASTER = "eqk-master-server";
const gptNano: ModelProfile = {
  model_id: "direct_openai::openai::openai::gpt-4.1-nano",
  provider_id: "openai",
  native: { tools: true },
};

const stubResponse: ChatCompletionResponse = {
  id: "chatcmpl-test",
  object: "chat.completion",
  created: 1700000000,
  model: "direct_openai::openai::openai::gpt-4.1-nano",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "Hi!" },
      finish_reason: "stop",
    },
  ],
};

const noopSearch: SearchBackend = {
  async search() {
    return [];
  },
};

function makeStore(liveHash?: string, revoked = false): KeyStore {
  return {
    async createKey() {
      throw new Error("not used");
    },
    async getByHash(hash) {
      if (hash !== liveHash) return null;
      return {
        id: "id-1",
        label: "",
        createdAt: 1,
        lastUsedAt: null,
        revoked,
      };
    },
    async listKeys() {
      return [];
    },
    async revokeById() {
      return null;
    },
    async touchLastUsed() {},
  };
}

function makeDeps(): HandlerDeps {
  return {
    registry: new ModelRegistry([gptNano]),
    searchBackend: noopSearch,
    litellmBaseUrl: "http://localhost:4000",
    litellmApiKey: "test-key",
    eloquentApiKey: MASTER,
    fetchImpl: async () =>
      new Response(JSON.stringify(stubResponse), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  };
}

function post(
  app: ReturnType<typeof createApp>,
  token?: string,
  body: unknown = {
    model: "direct_openai::openai::openai::gpt-4.1-nano",
    messages: [{ role: "user", content: "hello" }],
  },
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return app.request("/v1/chat/completions", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("server auth with issued keys", () => {
  it("accepts master key", async () => {
    const app = createApp(makeDeps(), { keyStore: makeStore() });
    const res = await post(app, MASTER);
    expect(res.status).toBe(200);
  });

  it("accepts live issued key", async () => {
    const issued = generateKey();
    const hash = hashKey(issued);
    const app = createApp(makeDeps(), { keyStore: makeStore(hash) });
    const res = await post(app, issued);
    expect(res.status).toBe(200);
  });

  it("rejects unknown key with 401", async () => {
    const app = createApp(makeDeps(), { keyStore: makeStore() });
    const res = await post(app, generateKey());
    expect(res.status).toBe(401);
  });

  it("rejects revoked key with 401", async () => {
    const issued = generateKey();
    const hash = hashKey(issued);
    const app = createApp(makeDeps(), {
      keyStore: makeStore(hash, true),
    });
    const res = await post(app, issued);
    expect(res.status).toBe(401);
  });

  it("bypasses rate limit for issued key", async () => {
    const issued = generateKey();
    const hash = hashKey(issued);
    const app = createApp(makeDeps(), { keyStore: makeStore(hash) });

    for (let i = 0; i < 65; i++) {
      const res = await post(app, issued);
      expect(res.status).not.toBe(429);
    }
  });
});
