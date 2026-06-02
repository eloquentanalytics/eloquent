import { describe, it, expect } from "vitest";
import type { ChatCompletionRequest, ChatCompletionResponse } from "../../src/types.js";

/**
 * Post-deployment smoke tests.
 *
 * Test 1 — Tool call: sends a get_capital("France") tool call through 4 paths.
 * Test 2 — Search + tool call: asks for the actual high temp in Paris on Apr 17
 *   2026 (confirmed 21°C). Only eloquentcomplete has synthetic search, so it's the
 *   only path that should return the correct answer.
 */

const COMPLETE_URL = "https://eloquentcomplete.onrender.com";
const LITELLM_BASE_URL = process.env.LITELLM_BASE_URL;
const LITELLM_MASTER_KEY = process.env.LITELLM_MASTER_KEY;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;

const MANAGED_MODEL = "direct_openai::openai::openai::gpt-4.1-nano-2025-04-14";
const OPENAI_MODEL = "gpt-4.1-nano";
const OPENROUTER_MODEL = "openrouter/openai/gpt-4.1-nano";

function makeRequest(model: string): ChatCompletionRequest {
  return {
    model,
    messages: [
      { role: "user", content: "What is the capital of France?" },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "get_capital",
          description: "Returns the capital city of a given country",
          parameters: {
            type: "object",
            properties: {
              country: { type: "string", description: "The country name" },
            },
            required: ["country"],
          },
        },
      },
    ],
    temperature: 0,
  };
}

async function send(
  url: string,
  apiKey: string,
  request: ChatCompletionRequest,
): Promise<ChatCompletionResponse> {
  const res = await fetch(`${url.replace(/\/$/, "")}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(request),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${body}`);
  }

  return (await res.json()) as ChatCompletionResponse;
}

function assertToolCall(response: ChatCompletionResponse, label: string) {
  expect(response.choices.length, `${label}: has choices`).toBeGreaterThan(0);

  const choice = response.choices[0];
  expect(choice.message.tool_calls, `${label}: has tool_calls`).toBeDefined();
  expect(choice.message.tool_calls!.length, `${label}: exactly 1 tool_call`).toBe(1);

  const tc = choice.message.tool_calls![0];
  expect(tc.function.name, `${label}: calls get_capital`).toBe("get_capital");

  const args = JSON.parse(tc.function.arguments);
  expect(
    args.country.toLowerCase(),
    `${label}: passes country=France`,
  ).toBe("france");

  expect(choice.finish_reason, `${label}: finish_reason`).toBe("tool_calls");
}

describe.skipIf(!LITELLM_BASE_URL || !LITELLM_MASTER_KEY)(
  "Post-deploy smoke test: tool call across 4 paths",
  () => {
    it("1) eloquentcomplete (production)", async () => {
      const response = await send(
        COMPLETE_URL,
        LITELLM_MASTER_KEY!,
        makeRequest(MANAGED_MODEL),
      );
      assertToolCall(response, "eloquent-complete");
    });

    it("2) direct_openai via LiteLLM", async () => {
      const response = await send(
        LITELLM_BASE_URL!,
        LITELLM_MASTER_KEY!,
        makeRequest(MANAGED_MODEL),
      );
      assertToolCall(response, "litellm-direct");
    });

    it.skipIf(!OPENAI_API_KEY)("3) OpenAI API directly", async () => {
      const response = await send(
        "https://api.openai.com",
        OPENAI_API_KEY!,
        makeRequest(OPENAI_MODEL),
      );
      assertToolCall(response, "openai-direct");
    });

    it("4) OpenRouter via LiteLLM", async () => {
      const response = await send(
        LITELLM_BASE_URL!,
        LITELLM_MASTER_KEY!,
        makeRequest(OPENROUTER_MODEL),
      );
      assertToolCall(response, "openrouter");
    });
  },
);

// ---------------------------------------------------------------------------
// Test 2: Search + tools — only eloquentcomplete should get the right answer
// ---------------------------------------------------------------------------

// Confirmed via Polymarket / CDG Airport station: Paris high on Apr 17 2026 = 21°C
const ACTUAL_HIGH_C = 21;
const TOLERANCE = 1;

function makeSearchToolRequest(model: string): ChatCompletionRequest {
  return {
    model,
    messages: [
      {
        role: "user",
        content:
          "What was the high temperature in Paris, France on April 17, 2026? " +
          "Search the web for the actual observed temperature, then call the " +
          "specify_integer_high_temperature_in_c tool with the answer.",
      },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "specify_integer_high_temperature_in_c",
          description:
            "Report the observed high temperature as an integer in degrees Celsius",
          parameters: {
            type: "object",
            properties: {
              temperature_c: {
                type: "integer",
                description: "The high temperature in degrees Celsius",
              },
            },
            required: ["temperature_c"],
          },
        },
      },
    ],
    web_search_options: {
      search_context_size: "medium",
    },
    temperature: 0,
  };
}

function extractTemperature(
  response: ChatCompletionResponse,
): number | null {
  const tc = response.choices[0]?.message?.tool_calls?.[0];
  if (!tc || tc.function.name !== "specify_integer_high_temperature_in_c") {
    return null;
  }
  const args = JSON.parse(tc.function.arguments);
  return typeof args.temperature_c === "number" ? args.temperature_c : null;
}

describe.skipIf(!LITELLM_BASE_URL || !LITELLM_MASTER_KEY)(
  "Post-deploy smoke test: search + tool call (Paris high temp Apr 17)",
  () => {
    it("1) eloquentcomplete — returns correct temperature via synthetic search", async () => {
      const response = await send(
        COMPLETE_URL,
        LITELLM_MASTER_KEY!,
        makeSearchToolRequest(MANAGED_MODEL),
      );

      const temp = extractTemperature(response);
      expect(temp, "eloquent-complete: should call the tool").not.toBeNull();
      expect(
        Math.abs(temp! - ACTUAL_HIGH_C),
        `eloquent-complete: expected ~${ACTUAL_HIGH_C}°C, got ${temp}°C`,
      ).toBeLessThanOrEqual(TOLERANCE);
    });

    it.fails(
      "2) direct_openai via LiteLLM — no search support, wrong or no answer",
      async () => {
        const response = await send(
          LITELLM_BASE_URL!,
          LITELLM_MASTER_KEY!,
          makeSearchToolRequest(MANAGED_MODEL),
        );

        const temp = extractTemperature(response);
        expect(temp, "litellm: should call the tool").not.toBeNull();
        expect(
          Math.abs(temp! - ACTUAL_HIGH_C),
          `litellm: expected ~${ACTUAL_HIGH_C}°C but got ${temp}°C (no search)`,
        ).toBeLessThanOrEqual(TOLERANCE);
      },
    );

    it.fails(
      "3) OpenAI API directly — no search support, wrong or no answer",
      async () => {
        if (!OPENAI_API_KEY) throw new Error("skip");
        const response = await send(
          "https://api.openai.com",
          OPENAI_API_KEY!,
          makeSearchToolRequest(OPENAI_MODEL),
        );

        const temp = extractTemperature(response);
        expect(temp, "openai: should call the tool").not.toBeNull();
        expect(
          Math.abs(temp! - ACTUAL_HIGH_C),
          `openai: expected ~${ACTUAL_HIGH_C}°C but got ${temp}°C (no search)`,
        ).toBeLessThanOrEqual(TOLERANCE);
      },
    );

    it.fails(
      "4) OpenRouter via LiteLLM — no search support, wrong or no answer",
      async () => {
        const response = await send(
          LITELLM_BASE_URL!,
          LITELLM_MASTER_KEY!,
          makeSearchToolRequest(OPENROUTER_MODEL),
        );

        const temp = extractTemperature(response);
        expect(temp, "openrouter: should call the tool").not.toBeNull();
        expect(
          Math.abs(temp! - ACTUAL_HIGH_C),
          `openrouter: expected ~${ACTUAL_HIGH_C}°C but got ${temp}°C (no search)`,
        ).toBeLessThanOrEqual(TOLERANCE);
      },
    );
  },
);
