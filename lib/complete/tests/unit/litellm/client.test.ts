import { describe, it, expect } from "vitest";
import { LiteLLMClient } from "../../../src/litellm/client.js";
import type { ModelInfoResponse } from "../../../src/litellm/types.js";

// --- Mock data matching real LiteLLM /model/info shape ---

const mockResponse: ModelInfoResponse = {
  data: [
    {
      model_name: "gpt-4o",
      litellm_params: { model: "openai/gpt-4o" },
      model_info: {
        id: "abc123",
        db_model: false,
        key: "gpt-4o",
        litellm_provider: "openai",
        mode: "chat",
        max_tokens: 16384,
        max_input_tokens: 128000,
        max_output_tokens: 16384,
        input_cost_per_token: 2.5e-6,
        output_cost_per_token: 1e-5,
        supports_function_calling: true,
        supports_reasoning: null,
        supports_web_search: null,
        supports_vision: true,
        supports_system_messages: true,
        supports_response_schema: true,
        tpm: null,
        rpm: null,
        supported_openai_params: [
          "temperature",
          "tools",
          "tool_choice",
          "stream",
        ],
      },
    },
    {
      model_name: "o4-mini",
      litellm_params: { model: "openai/o4-mini" },
      model_info: {
        id: "def456",
        db_model: false,
        key: "o4-mini",
        litellm_provider: "openai",
        mode: "chat",
        max_input_tokens: 200000,
        max_output_tokens: 100000,
        input_cost_per_token: 1.1e-6,
        output_cost_per_token: 4.4e-6,
        supports_function_calling: true,
        supports_reasoning: true,
        supports_vision: true,
        tpm: null,
        rpm: null,
      },
    },
    {
      model_name: "gpt-4.1-nano",
      litellm_params: { model: "openai/gpt-4.1-nano" },
      model_info: {
        id: "ghi789",
        db_model: false,
        key: "gpt-4.1-nano",
        litellm_provider: "openai",
        mode: "chat",
        max_input_tokens: 1047576,
        max_output_tokens: 32768,
        input_cost_per_token: 1e-7,
        output_cost_per_token: 4e-7,
        supports_function_calling: true,
        supports_reasoning: null,
        tpm: null,
        rpm: null,
      },
    },
  ],
};

function mockFetch(body: unknown, status = 200): typeof fetch {
  return async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
}

describe("LiteLLMClient", () => {
  describe("fetchModels", () => {
    it("returns all model entries", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "test-key",
        fetchImpl: mockFetch(mockResponse),
      });

      const models = await client.fetchModels();
      expect(models).toHaveLength(3);
      expect(models[0].model_name).toBe("gpt-4o");
      expect(models[1].model_name).toBe("o4-mini");
      expect(models[2].model_name).toBe("gpt-4.1-nano");
    });

    it("throws on non-200 response", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "bad-key",
        fetchImpl: mockFetch({ detail: "Unauthorized" }, 401),
      });

      await expect(client.fetchModels()).rejects.toThrow(
        /LiteLLM \/model\/info failed: 401/,
      );
    });

    it("sends authorization header", async () => {
      let capturedHeaders: Record<string, string> = {};
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "my-secret",
        fetchImpl: async (_url, init) => {
          capturedHeaders = Object.fromEntries(
            Object.entries(init?.headers ?? {}),
          );
          return new Response(JSON.stringify(mockResponse), { status: 200 });
        },
      });

      await client.fetchModels();
      expect(capturedHeaders.Authorization).toBe("Bearer my-secret");
    });

    it("strips trailing slash from baseUrl", async () => {
      let capturedUrl = "";
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000/",
        apiKey: "key",
        fetchImpl: async (url) => {
          capturedUrl = url as string;
          return new Response(JSON.stringify(mockResponse), { status: 200 });
        },
      });

      await client.fetchModels();
      expect(capturedUrl).toBe("http://localhost:4000/model/info");
    });
  });

  describe("getModelInfo", () => {
    it("returns typed ModelInfo for known model", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(mockResponse),
      });

      const info = await client.getModelInfo("gpt-4o");
      expect(info).not.toBeNull();
      expect(info!.id).toBe("abc123");
      expect(info!.litellm_provider).toBe("openai");
      expect(info!.supports_function_calling).toBe(true);
      expect(info!.supports_reasoning).toBeNull();
      expect(info!.max_input_tokens).toBe(128000);
      expect(info!.max_output_tokens).toBe(16384);
      expect(info!.input_cost_per_token).toBe(2.5e-6);
      expect(info!.output_cost_per_token).toBe(1e-5);
    });

    it("returns typed ModelInfo with reasoning support", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(mockResponse),
      });

      const info = await client.getModelInfo("o4-mini");
      expect(info).not.toBeNull();
      expect(info!.supports_reasoning).toBe(true);
      expect(info!.supports_function_calling).toBe(true);
      expect(info!.max_input_tokens).toBe(200000);
    });

    it("returns null for unknown model", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(mockResponse),
      });

      const info = await client.getModelInfo("no-such-model");
      expect(info).toBeNull();
    });

    it("exposes supported_openai_params as string array", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(mockResponse),
      });

      const info = await client.getModelInfo("gpt-4o");
      expect(info!.supported_openai_params).toEqual([
        "temperature",
        "tools",
        "tool_choice",
        "stream",
      ]);
    });
  });

  describe("getModelInfoMap", () => {
    it("returns Map keyed by model_name", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(mockResponse),
      });

      const map = await client.getModelInfoMap();
      expect(map.size).toBe(3);
      expect(map.has("gpt-4o")).toBe(true);
      expect(map.has("o4-mini")).toBe(true);
      expect(map.has("gpt-4.1-nano")).toBe(true);
      expect(map.get("gpt-4.1-nano")!.input_cost_per_token).toBe(1e-7);
    });
  });

  describe("fetchDetailedModels", () => {
    const responseWithWildcards: ModelInfoResponse = {
      data: [
        ...mockResponse.data,
        {
          model_name: "openrouter/*",
          litellm_params: { model: "openrouter/*" },
          model_info: {
            id: "wildcard-or",
            litellm_provider: "openrouter",
            db_model: false,
          },
        },
        {
          model_name: "huggingface/*",
          litellm_params: { model: "openai/*" },
          model_info: {
            id: "wildcard-hf",
            litellm_provider: "openai",
            db_model: false,
          },
        },
        {
          model_name: "openrouter/some/empty-model",
          litellm_params: { model: "openrouter/some/empty-model" },
          model_info: {
            id: "empty-db",
            db_model: true,
            // no capabilities, pricing, or context
          },
        },
        {
          model_name: "direct_openai::openai::openai::gpt-4o-2024-11-20",
          litellm_params: { model: "openai/gpt-4o-2024-11-20" },
          model_info: {
            id: "direct_openai::openai::openai::gpt-4o-2024-11-20",
            managed_by: "eloquent_registry",
            model_alias_id: "gpt-4o",
            snapshot_model_id: "gpt-4o-2024-11-20",
            publisher_id: "openai",
            model_family_id: "gpt_4o",
            capability_profile_id: "base",
            supports_function_calling: true,
            max_input_tokens: 128000,
            input_cost_per_token: 2.5e-6,
          },
        },
      ],
    };

    it("excludes wildcards by default", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(responseWithWildcards),
      });

      const models = await client.fetchDetailedModels();
      expect(models).toHaveLength(5); // 3 unmanaged + 1 empty db + 1 managed
      expect(models.every((m) => !m.model_name.includes("/*"))).toBe(true);
    });

    it("includes wildcards when excludeWildcards=false", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(responseWithWildcards),
      });

      const models = await client.fetchDetailedModels({
        excludeWildcards: false,
      });
      expect(models).toHaveLength(7);
    });

    it("requireMetadata filters out models with no capability/pricing/context", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(responseWithWildcards),
      });

      const models = await client.fetchDetailedModels({
        requireMetadata: true,
      });
      expect(models).toHaveLength(4); // 3 unmanaged + 1 managed (all have metadata)
      expect(
        models.every((m) => m.model_info.supports_function_calling != null),
      ).toBe(true);
    });

    it("combines both filters", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(responseWithWildcards),
      });

      const models = await client.fetchDetailedModels({
        excludeWildcards: true,
        requireMetadata: true,
      });
      expect(models).toHaveLength(4);
    });

    it("getModelInfoMap respects filters", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(responseWithWildcards),
      });

      const map = await client.getModelInfoMap({ requireMetadata: true });
      expect(map.size).toBe(4);
      expect(map.has("openrouter/*")).toBe(false);
      expect(map.has("openrouter/some/empty-model")).toBe(false);
    });

    it("managedOnly returns only eloquent_registry models", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(responseWithWildcards),
      });

      const models = await client.fetchDetailedModels({ managedOnly: true });
      expect(models).toHaveLength(1);
      expect(models[0].model_name).toBe(
        "direct_openai::openai::openai::gpt-4o-2024-11-20",
      );
      expect(models[0].model_info.managed_by).toBe("eloquent_registry");
      expect(models[0].model_info.model_alias_id).toBe("gpt-4o");
      expect(models[0].model_info.snapshot_model_id).toBe(
        "gpt-4o-2024-11-20",
      );
    });

    it("getModelInfoMap with managedOnly", async () => {
      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(responseWithWildcards),
      });

      const map = await client.getModelInfoMap({ managedOnly: true });
      expect(map.size).toBe(1);
      const info = map.get(
        "direct_openai::openai::openai::gpt-4o-2024-11-20",
      )!;
      expect(info.managed_by).toBe("eloquent_registry");
      expect(info.publisher_id).toBe("openai");
    });
  });

  describe("registry-enriched model_info", () => {
    it("exposes registry fields when present", async () => {
      const enrichedResponse: ModelInfoResponse = {
        data: [
          {
            model_name:
              "direct_openai::openai::openai::gpt-4o-2024-11-20",
            litellm_params: { model: "openai/gpt-4o-2024-11-20" },
            model_info: {
              id: "direct_openai::openai::openai::gpt-4o-2024-11-20",
              managed_by: "eloquent_registry",
              model_alias_id: "gpt-4o",
              snapshot_model_id: "gpt-4o-2024-11-20",
              publisher_id: "openai",
              model_family_id: "gpt_4o",
              capability_profile_id: "base",
              schema_setting_name: "model_info_schema",
              supports_function_calling: true,
              supports_reasoning: false,
              max_input_tokens: 128000,
              input_cost_per_token: 2.5e-6,
              output_cost_per_token: 1e-5,
            },
          },
        ],
      };

      const client = new LiteLLMClient({
        baseUrl: "http://localhost:4000",
        apiKey: "key",
        fetchImpl: mockFetch(enrichedResponse),
      });

      const info = await client.getModelInfo(
        "direct_openai::openai::openai::gpt-4o-2024-11-20",
      );
      expect(info).not.toBeNull();
      expect(info!.model_alias_id).toBe("gpt-4o");
      expect(info!.snapshot_model_id).toBe("gpt-4o-2024-11-20");
      expect(info!.publisher_id).toBe("openai");
      expect(info!.model_family_id).toBe("gpt_4o");
      expect(info!.capability_profile_id).toBe("base");
      expect(info!.schema_setting_name).toBe("model_info_schema");
    });
  });
});
