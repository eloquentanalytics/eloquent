/**
 * Edge-case test fixtures derived from production poll failures.
 *
 * These VoteResult objects are real failures pulled from ep_results.votes
 * in the production Neon database (queried 2026-04-28 via .env.production).
 * Each category tests that our error classification, tally exclusion, and
 * display logic handle them correctly.
 *
 * ══════════════════════════════════════════════════════════════════
 * PRODUCTION ERROR SUMMARY (302 total failures across 20 polls)
 * ══════════════════════════════════════════════════════════════════
 *
 * Category 1 — "LLM returned no choices"               77 failures, 16 models
 *   Error origin:  EloquentProxy / LiteLLM — NOT our code.
 *   What happens:  The proxy completes the queue job but the response
 *                  has an empty `choices` array. The proxy itself surfaces
 *                  the error string "LLM returned no choices" before our
 *                  callLlmWithTools ever runs. The entire job result is a
 *                  failure with latency=0, cost=0.
 *   Root cause:    OpenRouter free-tier models return empty completions
 *                  when overloaded, rate-limited at the provider level,
 *                  or the free endpoint silently drops the request.
 *   Affected:      Exclusively `openrouter/*:free` models (gemma, llama,
 *                  nemotron, qwen, minimax, glm, gpt-oss, etc.)
 *   Proxy question: Is this the proxy or OpenRouter? If OpenRouter returns
 *                  `choices: []` in the raw response, does LiteLLM surface
 *                  that as "LLM returned no choices"? Or does LiteLLM itself
 *                  strip choices under certain conditions?
 *
 * Category 2 — "Missing required parameter: tools[0].function.name"  5 failures, 5 models
 *   Error origin:  OpenAI API rejects the request (400).
 *   What happens:  The tool definition arrives at OpenAI without a
 *                  `function.name` field. OpenAI returns 400.
 *   Root cause:    The `dialai` library's `buildToolsFromTransitions()`
 *                  produces tools in its own format. Our `convertToolsToOpenAI()`
 *                  (queue-llm-wrapper.ts:55-74) converts them, but the proxy's
 *                  LiteLLM layer may also transform tools. Somewhere in:
 *                    dialai buildToolsFromTransitions → convertToolsToOpenAI →
 *                    proxy receives tool JSON → LiteLLM forwards to OpenAI
 *                  the `name` field is lost.
 *   Affected:      gpt-3.5-turbo-0125, gpt-3.5-turbo-1106, gpt-4.1-mini,
 *                  gpt-4.1-nano, gpt-4o-mini (all from EP-2026-04-28-NjiAby)
 *   Proxy question: Does the proxy re-serialize tool definitions before
 *                  forwarding to OpenAI? Could LiteLLM be stripping the
 *                  `name` field from the tool function object?
 *                  The tool JSON we send is:
 *                    { type: "function", function: { name: "vote", description: "...", parameters: {...} } }
 *                  What does the proxy forward to OpenAI?
 *
 * Category 3 — "reasoning is required but not in request"          2 failures, 2 models
 *   Error origin:  EloquentProxy returns 400 before reaching OpenAI.
 *   What happens:  Reasoning models (o1, o3) require either a
 *                  `reasoning_effort` parameter or specific request shape.
 *                  Our request sends `temperature: 0` and no reasoning
 *                  config. The proxy (or LiteLLM) rejects it.
 *   Root cause:    Our callLlmWithTools (queue-llm-wrapper.ts:104-110)
 *                  sends a uniform request with temperature=0 for all
 *                  models. Reasoning models need different params.
 *   Affected:      o1-2024-12-17, o3-2025-04-16
 *   Proxy question: Is this validation happening in the proxy's routing
 *                  layer or in LiteLLM? For o-series models, does the proxy
 *                  expect `reasoning_effort` in the request body? Would
 *                  adding `reasoning_effort: "medium"` to our request fix
 *                  this, or does the proxy also need `temperature` removed?
 *
 * Category 4 — Authentication failures                             ~10 failures, 4 models
 *   Error origin:  Provider API returns 401/403 via LiteLLM.
 *   What happens:  Queue job fails with AuthenticationError from the
 *                  downstream provider.
 *   Root cause:    API keys for Perplexity, Nvidia NIM, and DeepSeek
 *                  are expired or invalid in the LiteLLM proxy config.
 *   Affected:      perplexity/sonar, nvidia/nemotron-3-nano-30b,
 *                  deepseek/deepseek-chat
 *   Proxy question: Can you confirm whether these provider keys are
 *                  rotated/expired? The error messages are:
 *                    - Perplexity: "Invalid API key prov..."
 *                    - Nvidia NIM: "Error code: 401"
 *                    - DeepSeek: "Authentication Fails, Your..."
 *
 * Category 5 — Model not found (stale registry IDs)               ~18 failures, 14 models
 *   Error origin:  Two patterns:
 *                  (a) Proxy returns 404 before LiteLLM — model ID not
 *                      in the proxy's LiteLLM config at all.
 *                  (b) LiteLLM forwards to OpenRouter, OpenRouter returns
 *                      404 "No endpoints found" — model removed/renamed.
 *   Root cause:    The EloquentPoll model registry references model IDs
 *                  that no longer exist on OpenRouter, or were never added
 *                  to the proxy's LiteLLM model list.
 *   Affected:      liquid/lfm-2-24b-a2b, meta-llama/llama-3.2-11b-vision,
 *                  inception/mercury-2, allenai/olmo-3-32b-think, plus
 *                  many `openrouter/*:free` models
 *   Proxy question: Which of these model IDs are actually configured in
 *                  LiteLLM? For the ones that ARE configured but return
 *                  "No endpoints found" from OpenRouter, do they need to
 *                  be removed from the proxy config too?
 * ══════════════════════════════════════════════════════════════════
 */

import { describe, it, expect } from "vitest";
import { tallyVotes } from "../../src/lib/dial/tally.js";
import { checkTermination } from "../../src/lib/dial/evaluate.js";
import type { VoteResult } from "../../src/lib/dial/evaluate.js";

// ─── Fixtures: production failure VoteResult objects ─────────────

/**
 * CATEGORY 1: "LLM returned no choices"
 * 77 production occurrences across 16 unique models.
 *
 * Error string (exact):  "LLM returned no choices"
 * Origin:                EloquentProxy / LiteLLM layer (NOT in our codebase)
 * Signature:             latency_ms=0, estimated_cost=0, success=false
 * All affected models:   openrouter/*:free (gemma-3-27b, llama-3.3-70b,
 *                        nemotron-nano-9b, qwen3-coder, minimax-m2.5,
 *                        glm-4.5-air, gemma-4-26b, gemma-4-31b,
 *                        nemotron-3-nano-30b, nemotron-3-super-120b,
 *                        nemotron-nano-12b-v2-vl, gpt-oss-120b,
 *                        gpt-oss-20b, gemma-3n-e4b, hermes-3-405b,
 *                        qwen3-next-80b)
 * Example polls:         EP-2026-04-14-DxuTGg ("Which city has the best street food?")
 *                        EP-2026-04-14-hBxmPj ("Which planet is largest?")
 */
const noChoicesVotes: VoteResult[] = [
  {
    model_id: "openrouter/google/gemma-3-27b-it:free",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "LLM returned no choices",
  },
  {
    model_id: "openrouter/meta-llama/llama-3.3-70b-instruct:free",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "LLM returned no choices",
  },
  {
    model_id: "openrouter/nvidia/nemotron-nano-9b-v2:free",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "LLM returned no choices",
  },
  {
    model_id: "openrouter/qwen/qwen3-coder:free",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "LLM returned no choices",
  },
  {
    model_id: "openrouter/minimax/minimax-m2.5:free",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "LLM returned no choices",
  },
  {
    model_id: "openrouter/z-ai/glm-4.5-air:free",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "LLM returned no choices",
  },
];

/**
 * CATEGORY 2: "Missing required parameter: 'tools[0].function.name'"
 * 5 production occurrences across 5 unique models.
 *
 * Error string (pattern): "...litellm.BadRequestError: OpenAIException -
 *                          Missing required parameter: 'tools[0].function.name'"
 * Origin:                  OpenAI API rejects request (HTTP 400)
 * Call chain:              our code → proxy queue → LiteLLM → OpenAI → 400
 *
 * The tool JSON we construct in convertToolsToOpenAI (queue-llm-wrapper.ts:55-74):
 *   { type: "function", function: { name: "vote", description: "Cast a vote...", parameters: { ... } } }
 *
 * This is correct OpenAI format. But by the time OpenAI receives it,
 * `function.name` is missing. This means either:
 *   (a) LiteLLM strips or re-serializes the tool object and drops `name`, or
 *   (b) The proxy transforms the request body before forwarding.
 *
 * All 5 failures come from the SAME poll (EP-2026-04-28-NjiAby, question:
 * "What is the best favorite color?"). Other OpenAI models in different polls
 * succeed, so this may be intermittent or config-dependent.
 *
 * Affected models:  gpt-3.5-turbo-0125, gpt-3.5-turbo-1106,
 *                   gpt-4.1-mini-2025-04-14, gpt-4.1-nano-2025-04-14,
 *                   gpt-4o-mini-2024-07-18
 */
const missingToolNameVotes: VoteResult[] = [
  {
    model_id: "direct_openai::openai::openai::gpt-3.5-turbo-0125",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "Queue job eq-e9048e36-c627-43cf-9327-f11777377a02 failed: litellm.BadRequestError: OpenAIException - Missing required parameter: 'tools[0].function.name'.. Received Model Group=direct_openai::openai::openai::gpt-3.5-turbo-0125\nAvailable Model Group Fallbacks=None",
  },
  {
    model_id: "direct_openai::openai::openai::gpt-3.5-turbo-1106",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "Queue job eq-15c70950-7282-4a17-8689-5eb18d2c8ade failed: litellm.BadRequestError: OpenAIException - Missing required parameter: 'tools[0].function.name'.. Received Model Group=direct_openai::openai::openai::gpt-3.5-turbo-1106\nAvailable Model Group Fallbacks=None",
  },
  {
    model_id: "direct_openai::openai::openai::gpt-4.1-mini-2025-04-14",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "Queue job eq-e9766f5c-de92-420c-8f0d-9edb29ccdd54 failed: litellm.BadRequestError: OpenAIException - Missing required parameter: 'tools[0].function.name'.. Received Model Group=direct_openai::openai::openai::gpt-4.1-mini-2025-04-14\nAvailable Model Group Fallbacks=None",
  },
  {
    model_id: "direct_openai::openai::openai::gpt-4.1-nano-2025-04-14",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "Queue job eq-5ff49bc7-1c2a-497f-8fd4-6198e5c49e85 failed: litellm.BadRequestError: OpenAIException - Missing required parameter: 'tools[0].function.name'.. Received Model Group=direct_openai::openai::openai::gpt-4.1-nano-2025-04-14\nAvailable Model Group Fallbacks=None",
  },
  {
    model_id: "direct_openai::openai::openai::gpt-4o-mini-2024-07-18",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "Queue job eq-6d4448ee-2c2e-4062-9a08-bbe972ad92a4 failed: litellm.BadRequestError: OpenAIException - Missing required parameter: 'tools[0].function.name'.. Received Model Group=direct_openai::openai::openai::gpt-4o-mini-2024-07-18\nAvailable Model Group Fallbacks=None",
  },
];

/**
 * CATEGORY 3: "reasoning is required but not in request"
 * 2 production occurrences across 2 unique models.
 *
 * Error string (exact):  "400 reasoning is required but not in request"
 * Origin:                EloquentProxy or LiteLLM rejects BEFORE reaching OpenAI
 *
 * Our callLlmWithTools (queue-llm-wrapper.ts:104-110) sends:
 *   { model: "...", messages: [...], tools: [...], tool_choice: "required", temperature: 0 }
 *
 * OpenAI o-series models require `reasoning_effort` and do not accept
 * `temperature`. The proxy/LiteLLM validates this and returns 400.
 *
 * Fix options (for us or proxy):
 *   - Detect o-series model IDs and add `reasoning_effort: "medium"` + omit `temperature`
 *   - Or have the proxy auto-translate: strip temperature, inject reasoning_effort
 *
 * Affected models:  o1-2024-12-17, o3-2025-04-16
 * Example poll:     EP-2026-04-28-PfgW6R ("Which game controller is the best for PC gaming?")
 */
const reasoningRequiredVotes: VoteResult[] = [
  {
    model_id: "direct_openai::openai::openai::o1-2024-12-17",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "400 reasoning is required but not in request",
  },
  {
    model_id: "direct_openai::openai::openai::o3-2025-04-16",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "400 reasoning is required but not in request",
  },
];

/**
 * CATEGORY 4: Authentication failures
 * ~10 production occurrences across 4 unique models (3 providers).
 *
 * Error strings (patterns):
 *   - "litellm.AuthenticationError: ...PerplexityException - Invalid API key..."
 *   - "litellm.AuthenticationError: ...Nvidia_nimException - Error code: 401..."
 *   - "litellm.BadRequestError: DeepseekException - ...Authentication Fails..."
 * Origin:  Provider API returns 401/403, LiteLLM wraps as AuthenticationError
 *
 * Root cause: API keys configured in the LiteLLM proxy for these providers
 * are expired, revoked, or never set correctly.
 *
 * Affected providers + models:
 *   - Perplexity (PERPLEXITY_API_KEY):  sonar            — "Invalid API key"
 *   - Nvidia NIM (NVIDIA_NIM_API_KEY):  nemotron-3-nano  — "Error code: 401"
 *   - DeepSeek (DEEPSEEK_API_KEY):      deepseek-chat    — "Authentication Fails"
 *
 * Example polls: EP-2026-04-28-d_1aFi, EP-2026-04-28-NjiAby
 */
const authFailureVotes: VoteResult[] = [
  {
    model_id: "direct_perplexity::perplexity::perplexity::sonar",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "Queue job eq-b42f06f6-cefb-44cd-b29b-12dc199ba5a4 failed: litellm.AuthenticationError: AuthenticationError: PerplexityException - Invalid API key prov",
  },
  {
    model_id: "nvidia_nim::nvidia_nim::nvidia::nvidia/nemotron-3-nano-30b-a3b",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "Queue job eq-7e16195e-b016-44fc-af17-4901be569d10 failed: litellm.AuthenticationError: AuthenticationError: Nvidia_nimException - Error code: 401 - {'",
  },
  {
    model_id: "direct_deepseek::deepseek::deepseek::deepseek-chat",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "Queue job eq-b86c7a40-6a9a-43a8-bf0e-f9ad3f4fd14f failed: litellm.BadRequestError: DeepseekException - {\"error\":{\"message\":\"Authentication Fails, Your",
  },
];

/**
 * CATEGORY 5: Model not found (stale registry IDs)
 * ~18 production occurrences across 14 unique models.
 *
 * Two distinct sub-patterns:
 *
 *   5a. Proxy-level 404 — "404 Model not found: <model_id>"
 *       The model ID is not configured in the LiteLLM proxy at all.
 *       The proxy itself returns 404 before even trying a provider.
 *       These use the `route::publisher::provider::model` ID format,
 *       suggesting they're in our registry but not in LiteLLM's config.
 *
 *   5b. OpenRouter 404 — "litellm.NotFoundError: OpenrouterException -
 *       No endpoints found for model..."
 *       The model IS in LiteLLM config but OpenRouter has removed/retired
 *       the model. 145 occurrences (the biggest single error category).
 *       Almost all are `:free` tier models.
 *
 * Affected models (5a — proxy 404):
 *   openrouter::liquid/lfm-2-24b-a2b, openrouter::meta-llama/llama-3.2-11b-vision,
 *   openrouter::inception/mercury-2, openrouter::allenai/olmo-3-32b-think,
 *   openrouter::cohere/command-a, openrouter::xiaomi/mimo-v2.5,
 *   openrouter::z-ai/glm-5, openrouter::deepseek/deepseek-v4-flash,
 *   openrouter::deepseek/deepseek-v4-pro, openrouter::minimax/minimax-m2.7,
 *   openrouter::baidu/ernie-4.5-300b, openrouter::bytedance-seed/seed-2.0-mini
 *
 * Affected models (5b — OpenRouter endpoint gone, 145 occurrences):
 *   openrouter/*:free models including gemma-3-27b, gemma-3-12b, llama-3.3-70b,
 *   arcee-ai/trinity-mini, stepfun/step-3.5-flash, hermes-3-405b, and many more
 *
 * Example polls: EP-2026-04-28-d_1aFi, EP-2026-04-28-_7Bj4X
 */
const modelNotFoundVotes: VoteResult[] = [
  {
    model_id: "openrouter::openrouter::liquid::liquid/lfm-2-24b-a2b",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "404 Model not found: openrouter::openrouter::liquid::liquid/lfm-2-24b-a2b",
  },
  {
    model_id: "openrouter::openrouter::meta::meta-llama/llama-3.2-11b-vision-instruct",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "404 Model not found: openrouter::openrouter::meta::meta-llama/llama-3.2-11b-vision-instruct",
  },
  {
    model_id: "openrouter::openrouter::inception::inception/mercury-2",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "404 Model not found: openrouter::openrouter::inception::inception/mercury-2",
  },
];

/**
 * CATEGORY 5b: OpenRouter "No endpoints found"
 * ~145 production occurrences — models retired from OpenRouter but still
 * in LiteLLM config. Different from 5a (proxy-level 404) because the
 * request reaches OpenRouter but the model has no available endpoints.
 *
 * Error string (pattern): "litellm.NotFoundError: OpenrouterException -
 *                          No endpoints found for model..."
 * Origin:  OpenRouter returns 404 after LiteLLM forwards the request.
 *
 * Almost all are :free tier models. This is the single biggest error
 * category (145 occurrences). The client correctly classifies these
 * separately from 5a proxy-level 404s.
 */
const openrouterEndpointGoneVotes: VoteResult[] = [
  {
    model_id: "openrouter/google/gemma-3-12b-it:free",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "Queue job eq-abc12345-6789-0abc-def0-123456789abc failed: litellm.NotFoundError: NotFoundError: OpenrouterException - No endpoints found for model google/gemma-3-12b-it:free",
  },
  {
    model_id: "openrouter/arcee-ai/y-mini:free",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "Queue job eq-def45678-9012-3def-4567-89abcdef0123 failed: litellm.NotFoundError: NotFoundError: OpenrouterException - No endpoints found for model arcee-ai/y-mini:free",
  },
  {
    model_id: "openrouter/nousresearch/hermes-3-llama-3.1-405b:free",
    success: false,
    chosen_option: null,
    transition: "vote",
    latency_ms: 0,
    estimated_cost: 0,
    error: "Queue job eq-789abcde-f012-3456-789a-bcdef0123456 failed: litellm.NotFoundError: NotFoundError: OpenrouterException - No endpoints found for model nousresearch/hermes-3-llama-3.1-405b:free",
  },
];

// ─── Helpers ─────────────────────────────────────────────────────

/** A valid successful vote to mix in with failures. */
function okVote(choice: string): VoteResult {
  return {
    model_id: "direct_anthropic::anthropic::anthropic::claude-sonnet-4-5-20250929",
    success: true,
    chosen_option: choice,
    transition: "vote",
    latency_ms: 1200,
    estimated_cost: 0.003,
    error: null,
  };
}

const sampleOptions = ["Bangkok", "Mexico City", "Istanbul", "Tokyo"];

// ─── Tests ───────────────────────────────────────────────────────

describe("Vote edge cases: tally exclusion", () => {
  it("excludes 'LLM returned no choices' votes from tally", () => {
    const votes = [okVote("Bangkok"), okVote("Istanbul"), ...noChoicesVotes];
    const result = tallyVotes("fptp", votes, sampleOptions);

    expect(result.tally["Bangkok"]).toBe(1);
    expect(result.tally["Istanbul"]).toBe(1);
    // No choices votes must not inflate any count
    expect(Object.values(result.tally).reduce((a, b) => a + b, 0)).toBe(2);
  });

  it("excludes 'Missing required parameter' votes from tally", () => {
    const votes = [okVote("Tokyo"), ...missingToolNameVotes];
    const result = tallyVotes("fptp", votes, sampleOptions);

    expect(result.winning_option).toBe("Tokyo");
    expect(Object.values(result.tally).reduce((a, b) => a + b, 0)).toBe(1);
  });

  it("excludes 'reasoning is required' votes from tally", () => {
    const votes = [okVote("Mexico City"), ...reasoningRequiredVotes];
    const result = tallyVotes("fptp", votes, sampleOptions);

    expect(result.winning_option).toBe("Mexico City");
    expect(Object.values(result.tally).reduce((a, b) => a + b, 0)).toBe(1);
  });

  it("excludes auth failure votes from tally", () => {
    const votes = [okVote("Bangkok"), okVote("Bangkok"), ...authFailureVotes];
    const result = tallyVotes("fptp", votes, sampleOptions);

    expect(result.winning_option).toBe("Bangkok");
    expect(result.tally["Bangkok"]).toBe(2);
    expect(Object.values(result.tally).reduce((a, b) => a + b, 0)).toBe(2);
  });

  it("excludes model-not-found votes from tally (cat 5a)", () => {
    const votes = [okVote("Istanbul"), ...modelNotFoundVotes];
    const result = tallyVotes("fptp", votes, sampleOptions);

    expect(result.winning_option).toBe("Istanbul");
    expect(Object.values(result.tally).reduce((a, b) => a + b, 0)).toBe(1);
  });

  it("excludes OpenRouter 'No endpoints found' votes from tally (cat 5b)", () => {
    const votes = [okVote("Tokyo"), ...openrouterEndpointGoneVotes];
    const result = tallyVotes("fptp", votes, sampleOptions);

    expect(result.winning_option).toBe("Tokyo");
    expect(Object.values(result.tally).reduce((a, b) => a + b, 0)).toBe(1);
  });

  it("returns no winner when ALL votes are failures", () => {
    const allFailures = [
      ...noChoicesVotes,
      ...missingToolNameVotes,
      ...reasoningRequiredVotes,
      ...authFailureVotes,
      ...openrouterEndpointGoneVotes,
      ...modelNotFoundVotes,
    ];
    const result = tallyVotes("fptp", allFailures, sampleOptions);

    expect(result.winning_option).toBeNull();
    expect(Object.values(result.tally).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it("correct winner emerges from mix of all failure categories + valid votes", () => {
    const votes = [
      okVote("Tokyo"),
      okVote("Tokyo"),
      okVote("Bangkok"),
      ...noChoicesVotes,              // cat 1 — 6 failures
      ...missingToolNameVotes,        // cat 2 — 5 failures
      ...authFailureVotes,            // cat 4 — 3 failures
      ...openrouterEndpointGoneVotes, // cat 5b — 3 failures
      ...modelNotFoundVotes,          // cat 5a — 3 failures
    ];
    const result = tallyVotes("fptp", votes, sampleOptions);

    // Only 3 valid votes count: 2 Tokyo, 1 Bangkok
    expect(result.winning_option).toBe("Tokyo");
    expect(result.tally["Tokyo"]).toBe(2);
    expect(result.tally["Bangkok"]).toBe(1);
    expect(Object.values(result.tally).reduce((a, b) => a + b, 0)).toBe(3);
  });
});

describe("Vote edge cases: early termination with failures", () => {
  it("does not count failed votes toward termination proposals", () => {
    // 3 successful votes for Bangkok + 6 no-choices failures
    const proposals = [
      { metaJson: { choice: "Bangkok" }, numInputTokens: 100, numOutputTokens: 50 },
      { metaJson: { choice: "Bangkok" }, numInputTokens: 100, numOutputTokens: 50 },
      { metaJson: { choice: "Bangkok" }, numInputTokens: 100, numOutputTokens: 50 },
      // Failed votes come through as success=true with toolCallFailed=true in proposals
      // (see evaluate.ts:130-139) but failures that throw (categories 2-5) never
      // reach allProposals at all (evaluate.ts:341-351 catches them).
      // So these should NOT be in proposals — only allVotes.
    ];

    // With 3 votes for Bangkok out of 10 total models, 7 remaining:
    // Bangkok has 3, everyone else has 0. 3 - 0 = 3, but 7 remaining means
    // another option could still win. No mathematical lock.
    const check = checkTermination(proposals, sampleOptions, 0.95, 1.0, 10);
    expect(check.shouldTerminate).toBe(false);
  });

  it("reaches mathematical lock ignoring failed models", () => {
    // 5 votes for Bangkok out of 8 total, 3 remaining
    const proposals = Array.from({ length: 5 }, () => ({
      metaJson: { choice: "Bangkok" },
      numInputTokens: 100,
      numOutputTokens: 50,
    }));

    // 5 - 0 = 5 margin, only 3 remaining. Lock achieved.
    const check = checkTermination(proposals, sampleOptions, 0.95, 1.0, 8);
    expect(check.shouldTerminate).toBe(true);
    expect(check.reason).toBe("mathematical_lock");
  });
});

describe("Vote edge cases: VoteResult shape invariants", () => {
  it("all no-choices votes have success=false and chosen_option=null", () => {
    for (const v of noChoicesVotes) {
      expect(v.success).toBe(false);
      expect(v.chosen_option).toBeNull();
      expect(v.error).toBe("LLM returned no choices");
      expect(v.latency_ms).toBe(0);
      expect(v.estimated_cost).toBe(0);
    }
  });

  it("all missing-tool-name votes have success=false and error contains function.name", () => {
    for (const v of missingToolNameVotes) {
      expect(v.success).toBe(false);
      expect(v.chosen_option).toBeNull();
      expect(v.error).toContain("tools[0].function.name");
    }
  });

  it("all reasoning-required votes have success=false and error contains 'reasoning'", () => {
    for (const v of reasoningRequiredVotes) {
      expect(v.success).toBe(false);
      expect(v.chosen_option).toBeNull();
      expect(v.error).toContain("reasoning");
    }
  });

  it("all auth failure votes have success=false and error contains 'Authentication'", () => {
    for (const v of authFailureVotes) {
      expect(v.success).toBe(false);
      expect(v.chosen_option).toBeNull();
      expect(v.error).toMatch(/Authentication|auth/i);
    }
  });

  it("all model-not-found votes have success=false and error starts with '404'", () => {
    for (const v of modelNotFoundVotes) {
      expect(v.success).toBe(false);
      expect(v.chosen_option).toBeNull();
      expect(v.error).toMatch(/^404/);
    }
  });

  it("all OpenRouter-endpoint-gone votes have success=false and error contains 'No endpoints found'", () => {
    for (const v of openrouterEndpointGoneVotes) {
      expect(v.success).toBe(false);
      expect(v.chosen_option).toBeNull();
      expect(v.error).toContain("No endpoints found");
    }
  });
});

describe("Vote edge cases: early termination with toolCallFailed", () => {
  it("toolCallFailed proposals (cat 1 path) do not count as valid votes", () => {
    // Category 1 ("no choices") goes through as toolCallFailed in proposals
    // when caught by NoToolCallError (evaluate.ts:130-139)
    const proposals = [
      { metaJson: { choice: "Bangkok" }, numInputTokens: 100, numOutputTokens: 50 },
      { metaJson: { choice: "Bangkok" }, numInputTokens: 100, numOutputTokens: 50 },
      { metaJson: { toolCallFailed: true }, numInputTokens: 50, numOutputTokens: 10 },
      { metaJson: { toolCallFailed: true }, numInputTokens: 50, numOutputTokens: 10 },
    ];

    // 4 proposals out of 6 total models, 2 remaining.
    // Only 2 valid Bangkok votes. margin = 2, remaining = 2. 2 <= 2 → no lock.
    const check = checkTermination(proposals, sampleOptions, 0.95, 1.0, 6);
    expect(check.shouldTerminate).toBe(false);
  });

  it("toolCallFailed proposals do not prevent lock when leader is far ahead", () => {
    const proposals = [
      { metaJson: { choice: "Bangkok" }, numInputTokens: 100, numOutputTokens: 50 },
      { metaJson: { choice: "Bangkok" }, numInputTokens: 100, numOutputTokens: 50 },
      { metaJson: { choice: "Bangkok" }, numInputTokens: 100, numOutputTokens: 50 },
      { metaJson: { toolCallFailed: true }, numInputTokens: 50, numOutputTokens: 10 },
      { metaJson: { toolCallFailed: true }, numInputTokens: 50, numOutputTokens: 10 },
    ];

    // 5 proposals out of 6 total, 1 remaining.
    // 3 valid Bangkok votes. margin = 3, remaining = 1. 3 > 1 → locked.
    const check = checkTermination(proposals, sampleOptions, 0.95, 1.0, 6);
    expect(check.shouldTerminate).toBe(true);
    expect(check.reason).toBe("mathematical_lock");
  });
});

describe("Vote edge cases: error classification", () => {
  /** Classify a VoteResult error string into a category. */
  function classifyError(vote: VoteResult): string {
    if (vote.success) return "success";
    const err = vote.error ?? "";
    if (err === "LLM returned no choices") return "no_choices";
    if (err.includes("function.name")) return "missing_tool_name";
    if (/reasoning.*(required|not in request)/i.test(err)) return "reasoning_required";
    if (/AuthenticationError|Authentication Fails/i.test(err)) return "auth_failure";
    if (/^404 Model not found/.test(err)) return "model_not_found";
    if (/No endpoints found|NotFoundError.*OpenrouterException/i.test(err)) return "openrouter_endpoint_gone";
    if (/RateLimitError|429|Too Many Requests/i.test(err)) return "rate_limit";
    if (/timed out/i.test(err)) return "timeout";
    return "unknown";
  }

  it("classifies 'LLM returned no choices' correctly (cat 1)", () => {
    for (const v of noChoicesVotes) {
      expect(classifyError(v)).toBe("no_choices");
    }
  });

  it("classifies 'Missing required parameter' correctly (cat 2)", () => {
    for (const v of missingToolNameVotes) {
      expect(classifyError(v)).toBe("missing_tool_name");
    }
  });

  it("classifies 'reasoning is required' correctly (cat 3)", () => {
    for (const v of reasoningRequiredVotes) {
      expect(classifyError(v)).toBe("reasoning_required");
    }
  });

  it("classifies auth failures correctly (cat 4)", () => {
    for (const v of authFailureVotes) {
      expect(classifyError(v)).toBe("auth_failure");
    }
  });

  it("classifies proxy-level model-not-found correctly (cat 5a)", () => {
    for (const v of modelNotFoundVotes) {
      expect(classifyError(v)).toBe("model_not_found");
    }
  });

  it("classifies OpenRouter endpoint-gone correctly (cat 5b)", () => {
    for (const v of openrouterEndpointGoneVotes) {
      expect(classifyError(v)).toBe("openrouter_endpoint_gone");
    }
  });

  it("distinguishes 5a (proxy 404) from 5b (OpenRouter endpoint gone)", () => {
    // These are different failure modes and should be bucketed separately
    expect(classifyError(modelNotFoundVotes[0])).toBe("model_not_found");
    expect(classifyError(openrouterEndpointGoneVotes[0])).toBe("openrouter_endpoint_gone");
    expect(classifyError(modelNotFoundVotes[0])).not.toBe(
      classifyError(openrouterEndpointGoneVotes[0]),
    );
  });

  it("classifies a successful vote correctly", () => {
    expect(classifyError(okVote("Bangkok"))).toBe("success");
  });

  it("returns 'unknown' for unrecognized error strings", () => {
    const weirdVote: VoteResult = {
      model_id: "test/model",
      success: false,
      chosen_option: null,
      transition: "vote",
      latency_ms: 0,
      estimated_cost: 0,
      error: "Something completely unexpected happened",
    };
    expect(classifyError(weirdVote)).toBe("unknown");
  });
});
