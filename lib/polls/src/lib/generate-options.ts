import { submitAndAwaitChatCompletion } from "./eloquent-queue-client.js";
import type { ChatCompletionRequest, ChatCompletionResponse } from "./eloquent-queue-client.js";
import { config } from "../config.js";
import { log } from "./logger.js";

/**
 * Model used for option generation — fast and cheap.
 */
const GENERATOR_MODEL_ID = "direct_openai::openai::openai::gpt-4.1-nano-2025-04-14";

/**
 * Cost constants for gpt-4.1-nano (same formula as evaluate.ts estimateCost).
 */
const INPUT_COST_PER_1K = 0.003;
const OUTPUT_COST_PER_1K = 0.015;

/**
 * Tool definition for structured option output.
 */
const GENERATE_OPTIONS_TOOL = {
  type: "function" as const,
  function: {
    name: "return_options",
    description: "Return generated poll options for the given question.",
    parameters: {
      type: "object",
      properties: {
        options: {
          type: "array",
          items: { type: "string" },
          description: "4 distinct, concise answer options for the poll question. Each option should be 1-5 words.",
          minItems: 4,
          maxItems: 4,
        },
      },
      required: ["options"],
    },
  },
};

export interface GenerateOptionsResult {
  options: string[];
  estimated_cost_usd: number;
  usage?: { prompt_tokens: number; completion_tokens: number };
}

/**
 * Hardcoded fallback for E2E_TEST_MODE — avoids hitting the proxy.
 */
const E2E_FALLBACK: GenerateOptionsResult = {
  options: [
    "Option A (generated)",
    "Option B (generated)",
    "Option C (generated)",
    "Option D (generated)",
  ],
  estimated_cost_usd: 0.0001,
  usage: { prompt_tokens: 100, completion_tokens: 50 },
};

function estimateCost(inputTokens: number, outputTokens: number): number {
  return (inputTokens / 1000) * INPUT_COST_PER_1K + (outputTokens / 1000) * OUTPUT_COST_PER_1K;
}

// ── Structured diagnostic logging ────────────────────────────────────
//
// Every request emits a JSON log line with a fixed schema so you can
// grep production logs, collect failures, and build regression tests.
//
// Schema:
//   { _tag: "generate-options",
//     status: "OK" | "ERROR",
//     attempt, error_code?, error_message?,
//     question,                          ← user's original question
//     proxy_request: { model, messages, tools, tool_choice, temperature },
//     proxy_response?: { id, finish_reason, tool_calls, content, usage },
//     parsed_options?,                   ← what we extracted (or tried to)
//     duration_ms }
//
// To dump failures:  grep '"_tag":"generate-options"' logs | grep '"status":"ERROR"'

interface DiagnosticLog {
  _tag: "generate-options";
  status: "OK" | "ERROR";
  attempt: number;
  error_code?: string;
  error_message?: string;
  question: string;
  proxy_request: {
    model: string;
    messages: ChatCompletionRequest["messages"];
    tools: ChatCompletionRequest["tools"];
    tool_choice: ChatCompletionRequest["tool_choice"];
    temperature: number | undefined;
  };
  proxy_response?: {
    id: string | undefined;
    finish_reason: string | undefined;
    tool_calls: unknown;
    content: string | null | undefined;
    usage: ChatCompletionResponse["usage"];
  };
  parsed_options?: unknown;
  duration_ms: number;
}

function emitDiagnostic(d: DiagnosticLog): void {
  if (d.status === "ERROR") {
    log.error({ ...d }, "generate_options_diagnostic");
  } else {
    log.info({ ...d }, "generate_options_diagnostic");
  }
}

const MAX_RETRIES = 2;

/**
 * Single attempt to generate options via LLM.
 * Always emits a structured diagnostic log line (OK or ERROR).
 */
async function attemptGenerate(question: string, attempt: number): Promise<GenerateOptionsResult> {
  const t0 = Date.now();

  const proxyRequest: ChatCompletionRequest = {
    model: GENERATOR_MODEL_ID,
    messages: [
      {
        role: "system",
        content: "You generate concise poll answer options. Return exactly 4 distinct options. Each option should be 1-5 words, clear and unambiguous.",
      },
      {
        role: "user",
        content: `Generate 4 answer options for this poll question: "${question}"`,
      },
    ],
    tools: [GENERATE_OPTIONS_TOOL],
    tool_choice: "required",
    temperature: 0.7,
  };

  const baseDiag: Omit<DiagnosticLog, "status" | "duration_ms"> = {
    _tag: "generate-options",
    attempt,
    question,
    proxy_request: {
      model: proxyRequest.model,
      messages: proxyRequest.messages,
      tools: proxyRequest.tools,
      tool_choice: proxyRequest.tool_choice,
      temperature: proxyRequest.temperature,
    },
  };

  let response: ChatCompletionResponse;
  try {
    response = await submitAndAwaitChatCompletion(
      proxyRequest,
      { fastIntervalMs: 1000, slowIntervalMs: 3000, timeoutMs: 30000 },
    );
  } catch (err) {
    emitDiagnostic({
      ...baseDiag,
      status: "ERROR",
      error_code: "PROXY_CALL_FAILED",
      error_message: (err as Error).message,
      duration_ms: Date.now() - t0,
    });
    throw err;
  }

  const responseSummary = {
    id: response.id,
    finish_reason: response.choices[0]?.finish_reason,
    tool_calls: response.choices[0]?.message?.tool_calls,
    content: response.choices[0]?.message?.content,
    usage: response.usage,
  };

  const message = response.choices[0]?.message;
  const toolCall = message?.tool_calls?.[0];
  if (!toolCall || toolCall.function.name !== "return_options") {
    emitDiagnostic({
      ...baseDiag,
      status: "ERROR",
      error_code: "NO_TOOL_CALL",
      error_message: `Expected return_options tool call, got: ${toolCall?.function?.name ?? "none"}`,
      proxy_response: responseSummary,
      duration_ms: Date.now() - t0,
    });
    throw new Error("LLM did not return expected tool call");
  }

  let raw: unknown;
  try {
    raw = JSON.parse(toolCall.function.arguments);
  } catch {
    emitDiagnostic({
      ...baseDiag,
      status: "ERROR",
      error_code: "JSON_PARSE_FAILED",
      error_message: `Unparseable arguments: ${toolCall.function.arguments?.slice(0, 500)}`,
      proxy_response: responseSummary,
      duration_ms: Date.now() - t0,
    });
    throw new Error("LLM returned unparseable tool call arguments");
  }

  // Accept both `["a","b","c","d"]` and `{"options":["a","b","c","d"]}`
  const options: string[] = Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === "string")
    : Array.isArray((raw as Record<string, unknown>)?.options)
      ? ((raw as Record<string, unknown>).options as unknown[]).filter((v): v is string => typeof v === "string")
      : [];

  if (options.length < 2) {
    emitDiagnostic({
      ...baseDiag,
      status: "ERROR",
      error_code: "INVALID_OPTIONS",
      error_message: `Expected >= 2 string options, got ${options.length}`,
      proxy_response: responseSummary,
      parsed_options: raw,
      duration_ms: Date.now() - t0,
    });
    throw new Error("LLM returned invalid options");
  }

  const promptTokens = response.usage?.prompt_tokens ?? 0;
  const completionTokens = response.usage?.completion_tokens ?? 0;
  const result: GenerateOptionsResult = {
    options: options.slice(0, 10),
    estimated_cost_usd: estimateCost(promptTokens, completionTokens),
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens },
  };

  emitDiagnostic({
    ...baseDiag,
    status: "OK",
    proxy_response: responseSummary,
    parsed_options: result.options,
    duration_ms: Date.now() - t0,
  });

  return result;
}

/**
 * Generate poll options for a question using an LLM.
 * Retries up to MAX_RETRIES times on transient LLM failures.
 * Every attempt (success or failure) emits a structured JSON diagnostic log.
 *
 * In E2E_TEST_MODE, returns hardcoded options without making any API call.
 */
export async function generateOptionsForQuestion(question: string): Promise<GenerateOptionsResult> {
  if (config.E2E_TEST_MODE) {
    return E2E_FALLBACK;
  }

  let lastErr: Error | undefined;
  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    try {
      return await attemptGenerate(question, attempt);
    } catch (err) {
      lastErr = err as Error;
      if (attempt <= MAX_RETRIES) {
        log.warn(
          { attempt, max_attempts: MAX_RETRIES + 1, err },
          "generate_options_attempt_failed_retrying",
        );
      }
    }
  }

  throw lastErr;
}
