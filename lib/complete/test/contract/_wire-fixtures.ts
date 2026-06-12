/**
 * Wire-shape fixtures + assertions for the OpenAI request/response contract
 * coverage (SPEC §5.2.4 request-body contract, §5.6.1 result-delivery gate).
 *
 * The OpenAI-shaped response fixtures below are ported from the predecessor
 * proxy's `tests/fixtures/responses/native/*` corpus (the real provider
 * response shapes a worker delivers back through POST /v1/jobs/{id}/result).
 * They carry the canonical OpenAI chat.completion shape plus the
 * provider-specific sidecars the §5.6.1 gate must pass through verbatim
 * (o-series reasoning usage, DeepSeek reasoning_content, Anthropic content
 * arrays, Gemini grounding, Perplexity citations). The error-envelope
 * fixtures are the upstream-error matrix the worker maps into the OpenAI
 * error shape.
 *
 * `assertOpenAIErrorShape` is the predecessor's validator
 * (tests/helpers/validators.ts) repointed at complete's errorEnvelope()
 * output and the server's job-state→HTTP error bodies.
 */

// ---------------------------------------------------------------------------
// OpenAI error-envelope validator (ported from predecessor validators.ts)
// ---------------------------------------------------------------------------

/**
 * Assert that an error body matches the OpenAI error envelope shape:
 *   { error: { message: string, type: string, param?: ..., code?: ... } }
 * `message` and `type` must be non-empty strings. `param` and `code` may be
 * a string or null (complete's errorEnvelope() always sets them to null).
 */
export function assertOpenAIErrorShape(body: unknown): void {
  if (!body || typeof body !== "object") {
    throw new Error("Error body is not an object");
  }
  const env = body as { error?: unknown };
  if (!env.error || typeof env.error !== "object") {
    throw new Error("Error body missing 'error' object");
  }
  const err = env.error as Record<string, unknown>;
  if (typeof err.message !== "string" || err.message.length === 0) {
    throw new Error("Error.message must be a non-empty string");
  }
  if (typeof err.type !== "string" || err.type.length === 0) {
    throw new Error("Error.type must be a non-empty string");
  }
  if (err.param !== null && err.param !== undefined && typeof err.param !== "string") {
    throw new Error("Error.param must be a string or null when present");
  }
  if (err.code !== null && err.code !== undefined && typeof err.code !== "string") {
    throw new Error("Error.code must be a string or null when present");
  }
}

// ---------------------------------------------------------------------------
// OpenAI-shaped chat.completion response fixtures (ported native shapes)
//
// These are the bodies a worker POSTs back to /v1/jobs/{id}/result as
// { result: <fixture> }. All are valid OpenAI Chat Completions responses
// per SPEC §5.6.1 and must pass the delivery gate.
// ---------------------------------------------------------------------------

/** Plain text completion, finish_reason: "stop". */
export const openaiPlainText = {
  id: "chatcmpl-native-openai-plain",
  object: "chat.completion",
  created: 1_710_000_000,
  model: "gpt-4.1-nano",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "The answer is 42." },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
} as const;

/** Single OpenAI tool_calls, content empty, finish_reason: "tool_calls". */
export const openaiToolCalls = {
  id: "chatcmpl-native-openai-tool",
  object: "chat.completion",
  created: 1_710_000_000,
  model: "gpt-4.1-nano",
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
            function: { name: "get_weather", arguments: '{"location":"London"}' },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
  usage: { prompt_tokens: 22, completion_tokens: 14, total_tokens: 36 },
} as const;

/** Message content explicitly null on a pure tool call (valid per §5.6.1). */
export const openaiToolCallsNullContent = {
  id: "chatcmpl-native-openai-tool-null",
  object: "chat.completion",
  created: 1_710_000_000,
  model: "gpt-4.1-nano",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_def456",
            type: "function",
            function: { name: "lookup", arguments: "{}" },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
} as const;

/** Two parallel tool_calls — both survive the gate (shape-only, no collapse). */
export const openaiParallelToolCalls = {
  id: "chatcmpl-native-openai-parallel",
  object: "chat.completion",
  created: 1_710_000_001,
  model: "gpt-4.1-nano",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_first",
            type: "function",
            function: { name: "search_flights", arguments: '{"from":"LHR","to":"JFK"}' },
          },
          {
            id: "call_second",
            type: "function",
            function: { name: "search_hotels", arguments: '{"city":"New York"}' },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
  usage: { prompt_tokens: 35, completion_tokens: 28, total_tokens: 63 },
} as const;

/** o-series: usage carries completion_tokens_details.reasoning_tokens. */
export const openaiOSeriesReasoning = {
  id: "chatcmpl-native-openai-o-series",
  object: "chat.completion",
  created: 1_710_000_002,
  model: "o4-mini",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "After thinking, the answer is 7." },
      finish_reason: "stop",
    },
  ],
  usage: {
    prompt_tokens: 50,
    completion_tokens: 12,
    total_tokens: 62,
    completion_tokens_details: { reasoning_tokens: 480 },
  },
} as const;

/** DeepSeek: assistant message carries reasoning_content sidecar. */
export const deepseekReasoningContent = {
  id: "chatcmpl-native-deepseek-reasoning",
  object: "chat.completion",
  created: 1_710_000_003,
  model: "deepseek-reasoner",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: "The answer is 42.",
        reasoning_content: "Let me think... 6 * 7 = 42. So the answer is 42.",
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 18, completion_tokens: 8, total_tokens: 26 },
} as const;

/** Anthropic-raw: message content is an array of content parts. */
export const anthropicToolUse = {
  id: "chatcmpl-native-anthropic-tool",
  object: "chat.completion",
  created: 1_710_000_004,
  model: "anthropic/claude-3-5-sonnet",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "I will check the weather." },
          {
            type: "tool_use",
            id: "toolu_01ABCDEF",
            name: "get_weather",
            input: { location: "Berlin" },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
  usage: { prompt_tokens: 22, completion_tokens: 18, total_tokens: 40 },
} as const;

/** Gemini: per-choice grounding_metadata sidecar passes through. */
export const geminiGrounding = {
  id: "chatcmpl-native-gemini-grounding",
  object: "chat.completion",
  created: 1_710_000_005,
  model: "gemini/gemini-2.5-pro",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "Recent reports indicate widespread adoption." },
      finish_reason: "stop",
      grounding_metadata: {
        searchEntryPoint: { renderedContent: "<a>related searches</a>" },
        groundingChunks: [
          { web: { uri: "https://example.com/a", title: "Source A" } },
          { web: { uri: "https://example.com/b", title: "Source B" } },
        ],
      },
    },
  ],
  usage: { prompt_tokens: 14, completion_tokens: 10, total_tokens: 24 },
} as const;

/** Perplexity: top-level citations array beside the OpenAI shape. */
export const perplexityCitations = {
  id: "chatcmpl-native-perplexity-citations",
  object: "chat.completion",
  created: 1_710_000_006,
  model: "perplexity/sonar-pro",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "According to multiple sources, the value is increasing." },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 16, completion_tokens: 11, total_tokens: 27 },
  citations: [
    "https://example.com/cite1",
    "https://example.com/cite2",
    "https://example.com/cite3",
  ],
} as const;

/** finish_reason: "length" — truncated by max_tokens, valid. */
export const openaiLengthTruncated = {
  id: "chatcmpl-native-openai-length",
  object: "chat.completion",
  created: 1_710_000_007,
  model: "gpt-4.1-nano",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "This response was cut off because" },
      finish_reason: "length",
    },
  ],
  usage: { prompt_tokens: 8, completion_tokens: 16, total_tokens: 24 },
} as const;

/** finish_reason: null — a complete body that still reports a null reason. */
export const openaiNullFinishReason = {
  id: "chatcmpl-native-openai-null-finish",
  object: "chat.completion",
  created: 1_710_000_008,
  model: "gpt-4.1-nano",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "partial" },
      finish_reason: null,
    },
  ],
} as const;

/** Minimal valid: choices present, no usage, no id/object/created/model. */
export const openaiMinimal = {
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "ok" },
      finish_reason: "stop",
    },
  ],
} as const;

// ---------------------------------------------------------------------------
// Malformed result bodies — each must be rejected with 400 by the §5.6.1 gate
// ---------------------------------------------------------------------------

/** Empty choices array (overloaded-free-tier failure mode). Rejected. */
export const malformedEmptyChoices = {
  id: "chatcmpl-empty-001",
  object: "chat.completion",
  created: 1_714_300_000,
  model: "openrouter/google/gemma-3-27b-it:free",
  choices: [],
  usage: { prompt_tokens: 50, completion_tokens: 0, total_tokens: 50 },
} as const;

/** Choices omitted entirely. Rejected. */
export const malformedNoChoices = {
  id: "chatcmpl-no-choices",
  object: "chat.completion",
  created: 1_710_000_009,
  model: "m",
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
} as const;

/** Choice missing finish_reason. Rejected. */
export const malformedNoFinishReason = {
  id: "chatcmpl-no-finish",
  object: "chat.completion",
  choices: [{ index: 0, message: { role: "assistant", content: "hi" } }],
} as const;

/** Choice missing message. Rejected. */
export const malformedNoMessage = {
  id: "chatcmpl-no-message",
  object: "chat.completion",
  choices: [{ index: 0, finish_reason: "stop" }],
} as const;

/** Choice missing index. Rejected. */
export const malformedNoIndex = {
  id: "chatcmpl-no-index",
  object: "chat.completion",
  choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
} as const;

/** finish_reason outside the enum. Rejected. */
export const malformedBadFinishReason = {
  id: "chatcmpl-bad-finish",
  object: "chat.completion",
  choices: [
    { index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "explosion" },
  ],
} as const;

/** usage present but prompt_tokens non-numeric. Rejected. */
export const malformedBadUsage = {
  id: "chatcmpl-bad-usage",
  object: "chat.completion",
  choices: [
    { index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" },
  ],
  usage: { prompt_tokens: "lots", completion_tokens: 5, total_tokens: 10 },
} as const;

// ---------------------------------------------------------------------------
// OpenAI error-envelope fixtures (worker error variant — { error: <envelope> })
// Ported from the predecessor upstream-error matrix. These exercise the
// error-delivery branch (status='failed') and the GET-result 502 echo.
// ---------------------------------------------------------------------------

export const upstreamError400 = {
  error: {
    message: "Invalid 'model' parameter: 'gpt-foo' is not a recognised model",
    type: "invalid_request_error",
    param: "model",
    code: "model_not_found",
  },
} as const;

export const upstreamError401 = {
  error: {
    message: "AuthenticationError: PerplexityException - Invalid API key provided",
    type: "authentication_error",
    param: null,
    code: null,
  },
} as const;

export const upstreamError429 = {
  error: {
    message: "Rate limit reached for requests",
    type: "rate_limit_error",
    param: null,
    code: "rate_limit_exceeded",
  },
} as const;

export const upstreamError500 = {
  error: {
    message: "The server had an error while processing your request",
    type: "server_error",
    param: null,
    code: "internal_error",
  },
} as const;
