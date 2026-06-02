import { describe, it, expect, afterEach } from "vitest";
import { sendRequest } from "../helpers/integration.js";
import { transformResponse } from "../../src/transform/response.js";
import { mockLitellm, type MockLitellmHandle } from "./helpers/mock-litellm.js";
import { openaiToolCalls } from "../fixtures/responses/native/openai-tool-calls.js";
import { openaiParallelToolCalls } from "../fixtures/responses/native/openai-parallel-tool-calls.js";
import { openaiOSeriesReasoning } from "../fixtures/responses/native/openai-o-series-reasoning.js";
import { deepseekReasoningContent } from "../fixtures/responses/native/deepseek-reasoning-content.js";
import { anthropicToolUse } from "../fixtures/responses/native/anthropic-tool-use.js";
import { geminiGrounding } from "../fixtures/responses/native/gemini-grounding.js";
import { perplexityCitations } from "../fixtures/responses/native/perplexity-citations.js";
import { toolSingle } from "../fixtures/responses/synthetic/tool-single.js";
import { toolMultiple } from "../fixtures/responses/synthetic/tool-multiple.js";
import { toolMalformed } from "../fixtures/responses/synthetic/tool-malformed.js";
import { searchQueryEcho } from "../fixtures/responses/synthetic/search-query-echo.js";
import {
  assertNoCoTLeak,
  assertSyntheticResponseReconstructed,
  validateResponse,
} from "../helpers/validators.js";
import type {
  CapabilityFlags,
  ChatCompletionRequest,
} from "../../src/types.js";

const ENV = {
  LITELLM_BASE_URL: "https://litellm.test.local",
  LITELLM_MASTER_KEY: "sk-test-mock",
};

const baseRequest: ChatCompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "go" }],
};

const flags = (
  search = false,
  reasoning = false,
  tools = false
): CapabilityFlags => ({ search, reasoning, tools });

let installed: MockLitellmHandle | undefined;

function setEnv(): void {
  process.env.LITELLM_BASE_URL = ENV.LITELLM_BASE_URL;
  process.env.LITELLM_MASTER_KEY = ENV.LITELLM_MASTER_KEY;
}

afterEach(() => {
  installed?.restore();
  installed = undefined;
});

describe("mocked LiteLLM — native response shapes", () => {
  it("single OpenAI tool_calls passes through unchanged", async () => {
    setEnv();
    installed = mockLitellm({ response: openaiToolCalls });

    const raw = await sendRequest(baseRequest);
    const out = transformResponse(raw, flags(false, false, false));

    validateResponse(out);
    expect(installed.callCount()).toBe(1);
    expect(out.choices[0].message.tool_calls).toHaveLength(1);
    expect(out.choices[0].message.tool_calls![0].function.name).toBe("get_weather");
  });

  it("two OpenAI tool_calls collapse to one (G8 native side)", async () => {
    setEnv();
    installed = mockLitellm({ response: openaiParallelToolCalls });

    const raw = await sendRequest(baseRequest);
    const out = transformResponse(raw, flags());

    expect(out.choices[0].message.tool_calls).toHaveLength(1);
    expect(out.choices[0].message.tool_calls![0].id).toBe("call_first");
  });

  it("OpenAI o-series reasoning_tokens usage passes through", async () => {
    setEnv();
    installed = mockLitellm({ response: openaiOSeriesReasoning });

    const raw = await sendRequest(baseRequest);
    const out = transformResponse(raw, flags());
    validateResponse(out);
    // Pass-through: usage object preserved.
    expect((out.usage as Record<string, unknown> | undefined)?.completion_tokens_details).toEqual({
      reasoning_tokens: 480,
    });
  });

  it("DeepSeek reasoning_content sidecar passes through", async () => {
    setEnv();
    installed = mockLitellm({ response: deepseekReasoningContent });

    const raw = await sendRequest(baseRequest);
    const out = transformResponse(raw, flags());
    const msg = out.choices[0].message as Record<string, unknown>;
    expect(msg.reasoning_content).toBe(
      deepseekReasoningContent.choices[0].message.reasoning_content
    );
    expect(msg.content).toBe("The answer is 42.");
  });

  it("Anthropic content-array tool_use passes through (provider adapter G14 deferred)", async () => {
    setEnv();
    installed = mockLitellm({ response: anthropicToolUse });

    const raw = await sendRequest(baseRequest);
    const out = transformResponse(raw, flags());
    // Content array preserved verbatim.
    expect(Array.isArray(out.choices[0].message.content)).toBe(true);
  });

  it("Gemini grounding metadata sidecar passes through", async () => {
    setEnv();
    installed = mockLitellm({ response: geminiGrounding });

    const raw = await sendRequest(baseRequest);
    const out = transformResponse(raw, flags());
    expect(
      (out.choices[0] as Record<string, unknown>).grounding_metadata
    ).toBeDefined();
  });

  it("Perplexity top-level citations array passes through", async () => {
    setEnv();
    installed = mockLitellm({ response: perplexityCitations });

    const raw = await sendRequest(baseRequest);
    const out = transformResponse(raw, flags());
    expect((out as Record<string, unknown>).citations).toEqual([
      "https://example.com/cite1",
      "https://example.com/cite2",
      "https://example.com/cite3",
    ]);
  });

  describe("synthetic-text responses", () => {
    it("single <function_call> reconstructs tool_calls", async () => {
      setEnv();
      installed = mockLitellm({ response: toolSingle });

      const raw = await sendRequest(baseRequest);
      const out = transformResponse(raw, flags(false, false, true));

      expect(out.choices[0].message.tool_calls).toHaveLength(1);
      expect(out.choices[0].finish_reason).toBe("tool_calls");
      assertSyntheticResponseReconstructed(out, flags(false, false, true));
    });

    it("two <function_call> blocks collapse to one (G8 synthetic side)", async () => {
      setEnv();
      installed = mockLitellm({ response: toolMultiple });

      const raw = await sendRequest(baseRequest);
      const out = transformResponse(raw, flags(false, false, true));

      expect(out.choices[0].message.tool_calls).toHaveLength(1);
      expect(out.choices[0].message.tool_calls![0].function.name).toBe(
        "search_flights"
      );
    });

    it("malformed <function_call> falls back to plain text", async () => {
      setEnv();
      installed = mockLitellm({ response: toolMalformed });

      const raw = await sendRequest(baseRequest);
      const out = transformResponse(raw, flags(false, false, true));

      expect(out.choices[0].message.tool_calls).toBeUndefined();
      expect(out.choices[0].message.content).toBe(
        toolMalformed.choices[0].message.content
      );
    });

    it("stray <search_query> stripped when synthetic.search is on", async () => {
      setEnv();
      installed = mockLitellm({ response: searchQueryEcho });

      const raw = await sendRequest(baseRequest);
      const out = transformResponse(raw, flags(true));

      expect((out.choices[0].message.content as string)).not.toContain(
        "<search_query>"
      );
      assertNoCoTLeak(out);
    });
  });
});
