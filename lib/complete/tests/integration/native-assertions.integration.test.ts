import { describe, it, expect } from "vitest";
import {
  detectCapabilities,
  resolveNeeded,
  resolveFlags,
  validateCompatibility,
} from "../../src/capabilities.js";
import { transformRequest } from "../../src/transform/request.js";
import { transformResponse } from "../../src/transform/response.js";
import { sendRequest } from "../helpers/integration.js";
import { validateResponse } from "../helpers/validators.js";
import {
  o4mini,
  perplexitySonarPro,
  geminiFlash,
  deepseekReasoner,
  claudeSonnet,
} from "../fixtures/real-models.js";
import type { ChatCompletionRequest } from "../../src/types.js";

/**
 * §7.2.7 — Live provider-specific response assertions.
 *
 * Unlike the combo matrix in tests/integration/{000…111}.integration.test.ts
 * which exercises capability-combo plumbing across every (fixture × profile)
 * pair, this file asserts provider-specific surface that does not vary with
 * combo: o-series reasoning-token usage, Perplexity citations, Gemini
 * grounding metadata.
 *
 * DeepSeek reasoning_content and Anthropic tool_use → tool_calls normalization
 * are also asserted here; LiteLLM handles the provider translation, so these
 * pass without the G14 provider-adapter layer.
 */
describe("§7.2.7 native-provider assertions", () => {
  it("[o-series] usage.completion_tokens_details.reasoning_tokens is surfaced", async () => {
    const profile = o4mini;
    const request: ChatCompletionRequest = {
      model: profile.model_id,
      messages: [
        { role: "user", content: "What is 7 * 8? Answer with a single number." },
      ],
      reasoning_effort: "high",
      temperature: 0,
    };

    const requested = detectCapabilities(request);
    validateCompatibility(requested, profile);
    const native = resolveFlags(profile.native);
    const needed = resolveNeeded(requested, native);
    const transformed = transformRequest(request, native, requested);

    const raw = await sendRequest(transformed);
    const response = transformResponse(raw, needed);

    validateResponse(response);
    const usage = response.usage as Record<string, unknown> | undefined;
    const details = usage?.completion_tokens_details as
      | Record<string, unknown>
      | undefined;
    expect(details?.reasoning_tokens).toEqual(expect.any(Number));
    expect(details!.reasoning_tokens as number).toBeGreaterThanOrEqual(0);
  });

  it("[perplexity] citations array is surfaced on the response", async () => {
    const profile = perplexitySonarPro;
    const request: ChatCompletionRequest = {
      model: profile.model_id,
      messages: [{ role: "user", content: "What is the capital of France?" }],
      web_search_options: {},
      temperature: 0,
    };

    const requested = detectCapabilities(request);
    validateCompatibility(requested, profile);
    const native = resolveFlags(profile.native);
    const needed = resolveNeeded(requested, native);
    const transformed = transformRequest(request, native, requested);

    const raw = await sendRequest(transformed);
    const response = transformResponse(raw, needed);

    validateResponse(response);
    const citations = (response as Record<string, unknown>).citations;
    expect(Array.isArray(citations)).toBe(true);
    expect((citations as unknown[]).length).toBeGreaterThan(0);
    for (const c of citations as unknown[]) {
      expect(typeof c).toBe("string");
    }
  });

  it("[gemini] grounding metadata sidecar is surfaced on the response", async () => {
    const profile = geminiFlash;
    const request: ChatCompletionRequest = {
      model: profile.model_id,
      messages: [{ role: "user", content: "What is the capital of France?" }],
      web_search_options: {},
      temperature: 0,
    };

    const requested = detectCapabilities(request);
    validateCompatibility(requested, profile);
    const native = resolveFlags(profile.native);
    const needed = resolveNeeded(requested, native);
    const transformed = transformRequest(request, native, requested);

    const raw = await sendRequest(transformed);
    const response = transformResponse(raw, needed);

    validateResponse(response);
    // LiteLLM surfaces Gemini grounding at the top level as
    // vertex_ai_grounding_metadata (array), not per-choice grounding_metadata.
    const grounding = (response as Record<string, unknown>)
      .vertex_ai_grounding_metadata;
    expect(Array.isArray(grounding)).toBe(true);
    expect((grounding as unknown[]).length).toBeGreaterThan(0);
  });

  it("[deepseek] reasoning_content is surfaced on the canonical message field", async () => {
    const profile = deepseekReasoner;
    const request: ChatCompletionRequest = {
      model: profile.model_id,
      messages: [
        { role: "user", content: "What is 12 * 13? Answer with a single number." },
      ],
      reasoning_effort: "high",
      temperature: 0,
    };

    const requested = detectCapabilities(request);
    validateCompatibility(requested, profile);
    const native = resolveFlags(profile.native);
    const needed = resolveNeeded(requested, native);
    const transformed = transformRequest(request, native, requested);

    const raw = await sendRequest(transformed);
    const response = transformResponse(raw, needed);

    validateResponse(response);
    const msg = response.choices[0].message;
    expect(typeof msg.reasoning_content).toBe("string");
    expect((msg.reasoning_content ?? "").length).toBeGreaterThan(0);
  });

  it("[anthropic] tool_use content blocks are normalized to OpenAI tool_calls", async () => {
    const profile = claudeSonnet;
    const request: ChatCompletionRequest = {
      model: profile.model_id,
      messages: [
        { role: "user", content: "Use the get_weather tool to find the weather in Tokyo." },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Get current weather for a city",
            parameters: {
              type: "object",
              properties: { location: { type: "string" } },
              required: ["location"],
            },
          },
        },
      ],
      temperature: 0,
    };

    const requested = detectCapabilities(request);
    validateCompatibility(requested, profile);
    const native = resolveFlags(profile.native);
    const needed = resolveNeeded(requested, native);
    const transformed = transformRequest(request, native, requested);

    const raw = await sendRequest(transformed);
    const response = transformResponse(raw, needed);

    validateResponse(response);
    const msg = response.choices[0].message;
    expect(msg.tool_calls).toHaveLength(1);
    expect(msg.tool_calls![0].function.name).toBe("get_weather");
    expect(/^[A-Za-z0-9_-]+$/.test(msg.tool_calls![0].id)).toBe(true);
  });
});
