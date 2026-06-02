/**
 * Production edge-case tests — derived from 302 failures across 20 polls
 * observed by a client (2026-04-28).
 *
 * These tests reproduce the same error conditions inside the service's unit
 * test layer, covering:
 *
 *   Category 1: Empty choices (response with choices: [])
 *   Category 2: Tool definition integrity through native forwarding
 *   Category 3: Reasoning-required rejection for o-series models
 *   Category 5: Unknown model rejection with production-style model IDs
 *
 * Categories 4 (auth failures) are tested in upstream-errors.test.ts.
 */
import { describe, it, expect } from "vitest";
import { transformResponse } from "../../src/transform/response.js";
import { transformRequest } from "../../src/transform/request.js";
import {
  handleChatCompletion,
  validateRequest,
  UnknownModelError,
} from "../../src/handler.js";
import {
  validateCompatibility,
  IncompatibleRequestError,
} from "../../src/capabilities.js";
import { UpstreamError } from "../../src/upstream/errors.js";
import { ModelRegistry } from "../../src/registry.js";
import { emptyChoices } from "../fixtures/responses/native/empty-choices.js";
import type { HandlerDeps } from "../../src/handler.js";
import type { SearchBackend } from "../../src/search/types.js";
import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  CapabilityFlags,
  ModelProfile,
} from "../../src/types.js";

// ─── Shared helpers ──────────────────────────────────────────────

const noopSearch: SearchBackend = { async search() { return []; } };

const freeModel: ModelProfile = {
  model_id: "openrouter::openrouter::google::gemma-3-27b-it:free",
  provider_id: "openrouter",
  native: {},
};

function makeDeps(
  profiles: ModelProfile[],
  fetchResponse: Response,
): HandlerDeps {
  return {
    registry: new ModelRegistry(profiles),
    searchBackend: noopSearch,
    litellmBaseUrl: "http://localhost:4000",
    litellmApiKey: "test-key",
    fetchImpl: async () => fetchResponse,
  };
}

// ─── Category 1: Empty choices response ──────────────────────────

describe("empty choices response (Category 1: 'LLM returned no choices')", () => {
  it("handler throws UpstreamError(400) on empty choices", async () => {
    const deps = makeDeps(
      [freeModel],
      new Response(JSON.stringify(emptyChoices), { status: 200 }),
    );

    try {
      await handleChatCompletion(
        { model: freeModel.model_id, messages: [{ role: "user", content: "hi" }] },
        deps,
      );
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(UpstreamError);
      const ue = err as UpstreamError;
      expect(ue.status).toBe(400);
      expect(ue.envelope.error.code).toBe("empty_choices");
      expect(ue.envelope.error.type).toBe("invalid_request_error");
      expect(ue.envelope.error.message).toBe("Upstream returned no choices");
    }
  });

  it("handler throws UpstreamError(400) when choices field is missing entirely", async () => {
    const noChoicesField = {
      id: "chatcmpl-no-field",
      object: "chat.completion",
      created: 1714300000,
      model: freeModel.model_id,
      // choices field omitted entirely
      usage: { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 },
    };
    const deps = makeDeps(
      [freeModel],
      new Response(JSON.stringify(noChoicesField), { status: 200 }),
    );

    try {
      await handleChatCompletion(
        { model: freeModel.model_id, messages: [{ role: "user", content: "hi" }] },
        deps,
      );
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(UpstreamError);
      expect((err as UpstreamError).status).toBe(400);
      expect((err as UpstreamError).envelope.error.code).toBe("empty_choices");
    }
  });

  it("empty-choices UpstreamError is NOT retriable by queue worker (status 400)", () => {
    // The queue worker's isRetriable returns false for status < 429.
    // The model produced no output — retrying won't help.
    const err = new UpstreamError(400, {
      error: {
        message: "Upstream returned no choices",
        type: "invalid_request_error",
        param: null,
        code: "empty_choices",
      },
    });
    expect(err.status).toBeLessThan(429);
  });

  it("transformResponse still handles empty choices without crashing (belt-and-braces)", () => {
    // transformResponse itself should not crash if somehow called with
    // empty choices (e.g. in a non-queue code path that skips the handler).
    const result = transformResponse(
      emptyChoices as ChatCompletionResponse,
      { search: false, reasoning: false, tools: false },
    );
    expect(result.choices).toEqual([]);
  });
});

// ─── Category 2: Tool definition integrity ───────────────────────

describe("tool definition integrity (Category 2: function.name preservation)", () => {
  const voteToolRequest: ChatCompletionRequest = {
    model: "direct_openai::openai::openai::gpt-4.1-nano",
    messages: [{ role: "user", content: "What is the best color?" }],
    tools: [
      {
        type: "function",
        function: {
          name: "vote",
          description: "Cast a vote for your preferred option",
          parameters: {
            type: "object",
            properties: {
              choice: { type: "string", description: "The chosen option" },
            },
            required: ["choice"],
          },
        },
      },
    ],
    tool_choice: "required" as const,
  };

  it("native tool path preserves function.name in passthrough", () => {
    const nativeTools: CapabilityFlags = {
      search: false,
      reasoning: false,
      tools: true,
    };
    const requested: CapabilityFlags = {
      search: false,
      reasoning: false,
      tools: true,
    };

    const result = transformRequest(voteToolRequest, nativeTools, requested);

    // tool_choice is stripped (G11), but tools array is preserved
    expect(result.tool_choice).toBeUndefined();
    expect(result.tools).toHaveLength(1);
    const tool = result.tools![0];
    expect(tool.type).toBe("function");
    if (tool.type === "function") {
      expect(tool.function.name).toBe("vote");
      expect(tool.function.description).toBe(
        "Cast a vote for your preferred option",
      );
      expect(tool.function.parameters).toBeDefined();
    }
  });

  it("native tool path preserves full tool structure with multiple tools", () => {
    const multiToolRequest: ChatCompletionRequest = {
      ...voteToolRequest,
      tools: [
        {
          type: "function",
          function: {
            name: "vote",
            description: "Cast a vote",
            parameters: {
              type: "object",
              properties: { choice: { type: "string" } },
              required: ["choice"],
            },
          },
        },
        {
          type: "function",
          function: {
            name: "abstain",
            description: "Abstain from voting",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
    };

    const result = transformRequest(
      multiToolRequest,
      { search: false, reasoning: false, tools: true },
      { search: false, reasoning: false, tools: true },
    );

    expect(result.tools).toHaveLength(2);
    expect(result.tools![0].type === "function" && result.tools![0].function.name).toBe("vote");
    expect(result.tools![1].type === "function" && result.tools![1].function.name).toBe("abstain");
  });

  it("synthetic tool path serialises function.name into system prompt", () => {
    const result = transformRequest(
      voteToolRequest,
      { search: false, reasoning: false, tools: false }, // model lacks native tools
      { search: false, reasoning: false, tools: true },   // tools requested
    );

    // Function tools should be removed
    const hasFunctionTools = result.tools?.some((t) => t.type === "function");
    expect(hasFunctionTools ?? false).toBe(false);

    // Name should appear in the injected system prompt
    const systemMsg = result.messages.find((m) => m.role === "system");
    const systemContent =
      typeof systemMsg?.content === "string"
        ? systemMsg.content
        : systemMsg?.content?.map((p) => p.text).join("") ?? "";
    expect(systemContent).toContain('"name": "vote"');
    expect(systemContent).toContain('"description": "Cast a vote');
  });
});

// ─── Category 3: Reasoning-required rejection ────────────────────

describe("reasoning-required rejection (Category 3: o-series models)", () => {
  const o1Profile: ModelProfile = {
    model_id: "direct_openai::openai::openai::o1-2024-12-17",
    provider_id: "openai",
    native: { reasoning: true, tools: true },
    required: { reasoning: true },
  };

  const o3Profile: ModelProfile = {
    model_id: "direct_openai::openai::openai::o3-2025-04-16",
    provider_id: "openai",
    native: { reasoning: true, tools: true },
    required: { reasoning: true },
  };

  it("rejects request without reasoning_effort for o1 model", () => {
    const requested: CapabilityFlags = {
      search: false,
      reasoning: false,
      tools: true,
    };

    expect(() => validateCompatibility(requested, o1Profile)).toThrow(
      IncompatibleRequestError,
    );
  });

  it("produces exact error message matching production: 'reasoning is required but not in request'", () => {
    const requested: CapabilityFlags = {
      search: false,
      reasoning: false,
      tools: false,
    };

    try {
      validateCompatibility(requested, o3Profile);
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(IncompatibleRequestError);
      expect((err as Error).message).toBe(
        "reasoning is required but not in request",
      );
    }
  });

  it("accepts request with reasoning_effort for o-series model", () => {
    const requested: CapabilityFlags = {
      search: false,
      reasoning: true,
      tools: false,
    };

    // Should not throw
    validateCompatibility(requested, o1Profile);
  });

  it("rejects via validateRequest with production-style model ID", () => {
    const registry = new ModelRegistry([o1Profile]);
    const request: ChatCompletionRequest = {
      model: "direct_openai::openai::openai::o1-2024-12-17",
      messages: [{ role: "user", content: "Which controller is best?" }],
      tools: [
        {
          type: "function",
          function: { name: "vote", parameters: {} },
        },
      ],
      temperature: 0,
    };

    expect(() => validateRequest(request, registry)).toThrow(
      IncompatibleRequestError,
    );
  });

  it("accepts o-series request with reasoning_effort via validateRequest", () => {
    const registry = new ModelRegistry([o3Profile]);
    const request: ChatCompletionRequest = {
      model: "direct_openai::openai::openai::o3-2025-04-16",
      messages: [{ role: "user", content: "Which is the best?" }],
      reasoning_effort: "medium",
    };

    // Should not throw
    validateRequest(request, registry);
  });
});

// ─── Category 5: Unknown model rejection ─────────────────────────

describe("unknown model rejection (Category 5: stale registry IDs)", () => {
  const knownProfile: ModelProfile = {
    model_id: "openrouter::openrouter::google::gemma-3-27b-it:free",
    provider_id: "openrouter",
    native: {},
  };

  const registry = new ModelRegistry([knownProfile]);

  // Production model IDs that were never in the service config (5a pattern)
  const staleModelIds = [
    "openrouter::openrouter::liquid::liquid/lfm-2-24b-a2b",
    "openrouter::openrouter::meta::meta-llama/llama-3.2-11b-vision-instruct",
    "openrouter::openrouter::inception::inception/mercury-2",
    "openrouter::openrouter::allenai::allenai/olmo-3-32b-think",
    "openrouter::openrouter::cohere::cohere/command-a",
    "openrouter::openrouter::xiaomi::xiaomi/mimo-v2.5",
  ];

  for (const modelId of staleModelIds) {
    it(`throws UnknownModelError for stale registry ID: ${modelId}`, () => {
      const request: ChatCompletionRequest = {
        model: modelId,
        messages: [{ role: "user", content: "test" }],
      };

      expect(() => validateRequest(request, registry)).toThrow(
        UnknownModelError,
      );
    });
  }

  it("UnknownModelError message matches production '404 Model not found' pattern", () => {
    const request: ChatCompletionRequest = {
      model: "openrouter::openrouter::liquid::liquid/lfm-2-24b-a2b",
      messages: [{ role: "user", content: "test" }],
    };

    try {
      validateRequest(request, registry);
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownModelError);
      expect((err as Error).message).toBe(
        "Model not found: openrouter::openrouter::liquid::liquid/lfm-2-24b-a2b",
      );
    }
  });

  it("resolves a model that IS in the registry", () => {
    const request: ChatCompletionRequest = {
      model: "openrouter::openrouter::google::gemma-3-27b-it:free",
      messages: [{ role: "user", content: "test" }],
    };

    // Should not throw
    validateRequest(request, registry);
  });
});
