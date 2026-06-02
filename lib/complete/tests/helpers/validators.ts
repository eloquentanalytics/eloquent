import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  CapabilityFlags,
  ChatMessage,
  ToolCall,
} from "../../src/types.js";

/** Validate that a request fixture has the minimum required fields. */
export function validateRequestFixture(request: ChatCompletionRequest): void {
  if (!request.model) throw new Error("Fixture missing 'model'");
  if (!request.messages || request.messages.length === 0)
    throw new Error("Fixture missing 'messages'");
}

/**
 * Assertion modes for synthetic search post-injection:
 *  - "stripped-only" (default): only verify that web_search fields are gone.
 *  - "injected": verify a <search_usage> system message exists and the last
 *    user message begins with a <search_results> block.
 *  - "fallback": verify the empty-note system message exists and the last
 *    user message was not prefixed with <search_results>.
 */
export type SearchAssertionMode = "stripped-only" | "injected" | "fallback";

export interface SyntheticAssertionOptions {
  searchMode?: SearchAssertionMode;
}

/** Assert that a transformed request has no traces of the given synthetic capabilities. */
export function assertSyntheticCapsRemoved(
  request: ChatCompletionRequest,
  synthetic: CapabilityFlags,
  options: SyntheticAssertionOptions = {}
): void {
  if (synthetic.search) {
    // No web_search tools should remain
    const hasWebSearch = request.tools?.some((t) => t.type === "web_search");
    if (hasWebSearch)
      throw new Error("Transformed request still has web_search tool");
    if (request.web_search_options)
      throw new Error("Transformed request still has web_search_options");

    const mode: SearchAssertionMode = options.searchMode ?? "stripped-only";
    if (mode === "injected") assertSearchResultsInjected(request);
    if (mode === "fallback") assertSearchFallbackInjected(request);
  }

  if (synthetic.reasoning) {
    if (request.reasoning_effort)
      throw new Error("Transformed request still has reasoning_effort");
    if (request.max_tokens !== 16384)
      throw new Error("Transformed request should have max_tokens=16384 for synthetic reasoning");
    const lastUserMsg = [...request.messages].reverse().find((m) => m.role === "user");
    const content =
      typeof lastUserMsg?.content === "string"
        ? lastUserMsg.content
        : lastUserMsg?.content?.map((p) => p.text).join("") ?? "";
    // G7: trigger preserves the Kojima phrase and adds a tag scaffold so the
    // response transformer can lift <thinking> blocks into reasoning_content.
    if (!content.includes("Let's think step by step."))
      throw new Error("Transformed request should append the Kojima CoT trigger");
    if (!content.includes("<thinking>"))
      throw new Error("Transformed request should ask the model for <thinking> tags");
  }

  if (synthetic.tools) {
    const hasFunctionTools = request.tools?.some(
      (t) => t.type === "function"
    );
    if (hasFunctionTools)
      throw new Error("Transformed request still has function tools");
    if (request.tool_choice)
      throw new Error("Transformed request still has tool_choice");
  }
}

/** Validate a response has the basic structural shape. */
export function validateResponse(response: ChatCompletionResponse): void {
  if (!response.id) throw new Error("Response missing 'id'");
  if (!response.choices || response.choices.length === 0)
    throw new Error("Response missing 'choices'");
  for (const choice of response.choices) {
    if (!choice.message) throw new Error("Choice missing 'message'");
    if (choice.finish_reason === undefined)
      throw new Error("Choice missing 'finish_reason'");
  }
}

// ---------------------------------------------------------------------------
// Search-injection assertions
// ---------------------------------------------------------------------------

function firstSystemContentContaining(
  messages: ChatMessage[],
  substr: string
): string | undefined {
  for (const m of messages) {
    if (m.role !== "system") continue;
    const text = typeof m.content === "string" ? m.content : m.content.map((p) => p.text).join("");
    if (text.includes(substr)) return text;
  }
  return undefined;
}

function countSystemMessagesContaining(
  messages: ChatMessage[],
  substr: string
): number {
  let n = 0;
  for (const m of messages) {
    if (m.role !== "system") continue;
    const text = typeof m.content === "string" ? m.content : m.content.map((p) => p.text).join("");
    if (text.includes(substr)) n++;
  }
  return n;
}

function lastUserContent(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      const c = messages[i].content;
      return typeof c === "string" ? c : c.map((p) => p.text).join("");
    }
  }
  throw new Error("Request has no user message");
}

function assertSearchResultsInjected(request: ChatCompletionRequest): void {
  const usageCount = countSystemMessagesContaining(request.messages, "<search_usage>");
  if (usageCount !== 1) {
    throw new Error(
      `Expected exactly one system message containing <search_usage>, got ${usageCount}`
    );
  }
  const userContent = lastUserContent(request.messages);
  if (!userContent.startsWith("<search_results")) {
    throw new Error(
      "Expected last user message to begin with a <search_results> block"
    );
  }
  const closingIdx = userContent.indexOf("</search_results>");
  if (closingIdx === -1) {
    throw new Error("Expected last user message to contain </search_results>");
  }
  const block = userContent.slice(0, closingIdx);
  const resultCount = (block.match(/<result\s/g) ?? []).length;
  if (resultCount < 1 || resultCount > 5) {
    throw new Error(
      `Expected 1-5 <result> children in <search_results>, got ${resultCount}`
    );
  }
}

// ---------------------------------------------------------------------------
// §7.4 assertion helpers
// ---------------------------------------------------------------------------

/**
 * Complement to `assertSyntheticCapsRemoved`: assert that a transformed
 * response carries the canonical OpenAI surface for whichever synthetic caps
 * were active. Today this enforces:
 *  - `synthetic.tools`: at most one `tool_calls` entry; if present, no
 *    residual `<function_call>` blocks remain in `content`; finish_reason
 *    is `"tool_calls"`.
 *  - `synthetic.search`: no stray `<search_query>` echoes in content.
 *  - `synthetic.reasoning`: after G7, `<thinking>` blocks are extracted
 *    into `reasoning_content`. We only assert that there is at least one
 *    user-visible content character *or* a tool call (a response that
 *    produced only a `<thinking>` block legitimately has empty content).
 */
export function assertSyntheticResponseReconstructed(
  response: ChatCompletionResponse,
  synthetic: CapabilityFlags
): void {
  for (const choice of response.choices) {
    const message = choice.message;
    const content =
      typeof message.content === "string"
        ? message.content
        : message.content?.map((p) => p.text).join("") ?? "";

    if (synthetic.tools) {
      if (message.tool_calls && message.tool_calls.length > 1) {
        throw new Error(
          `Reconstructed response should have at most 1 tool_calls entry, got ${message.tool_calls.length}`
        );
      }
      if (message.tool_calls && message.tool_calls.length === 1) {
        if (content.includes("<function_call>")) {
          throw new Error(
            "Reconstructed response still contains a <function_call> block in content"
          );
        }
        if (choice.finish_reason !== "tool_calls") {
          throw new Error(
            `Reconstructed response with tool_calls should have finish_reason="tool_calls", got "${choice.finish_reason}"`
          );
        }
      }
    }

    if (synthetic.search) {
      if (content.includes("<search_query>")) {
        throw new Error(
          "Reconstructed response still contains a <search_query> echo"
        );
      }
    }

    if (synthetic.reasoning) {
      if (content.length === 0 && !message.tool_calls?.length) {
        throw new Error(
          "Reconstructed response has empty content and no tool_calls"
        );
      }
    }
  }
}

/**
 * Assert that no chain-of-thought / scaffolding tokens have leaked into the
 * user-visible content. Covers `<thinking>`, `<reasoning>`, and stray
 * `<search_query>` echoes that the response transformer is supposed to strip.
 */
export function assertNoCoTLeak(response: ChatCompletionResponse): void {
  const leakers = ["<thinking>", "<reasoning>", "<search_query>"];
  for (const choice of response.choices) {
    const content =
      typeof choice.message.content === "string"
        ? choice.message.content
        : choice.message.content?.map((p) => p.text).join("") ?? "";
    for (const tag of leakers) {
      if (content.includes(tag)) {
        throw new Error(
          `Chain-of-thought leak: user-visible content contains "${tag}"`
        );
      }
    }
  }
}

/**
 * Assert that the response's tool-call IDs are stable across turns.
 *
 * G9 semantics: synthetic tool-call IDs are content-addressed —
 * `call_synthetic_<12-hex>` where the hex prefix is sha256(name + canonical
 * arguments). Two calls with identical (name, arguments) pairs therefore
 * produce identical IDs, and an ID reused across turns must carry the same
 * function name and arguments string.
 */
export function assertStableToolCallIds(
  response: ChatCompletionResponse,
  prior?: ChatCompletionResponse
): void {
  const collect = (r?: ChatCompletionResponse): ToolCall[] => {
    if (!r) return [];
    const out: ToolCall[] = [];
    for (const c of r.choices) {
      for (const tc of c.message.tool_calls ?? []) out.push(tc);
    }
    return out;
  };

  const current = collect(response);
  for (const tc of current) {
    if (typeof tc.id !== "string" || tc.id.length === 0) {
      throw new Error("Tool call missing string id");
    }
    if (tc.id.startsWith("call_synthetic_")) {
      const suffix = tc.id.slice("call_synthetic_".length);
      if (!/^[a-f0-9]{12}$/.test(suffix)) {
        throw new Error(
          `Synthetic tool call id "${tc.id}" does not match call_synthetic_<12-hex> format`
        );
      }
    }
  }

  const priorCalls = collect(prior);
  if (priorCalls.length === 0) return;
  const priorById = new Map(priorCalls.map((tc) => [tc.id, tc]));
  for (const tc of current) {
    const match = priorById.get(tc.id);
    if (!match) continue;
    if (match.function.name !== tc.function.name) {
      throw new Error(
        `Tool call id ${tc.id} reused with different function name (${match.function.name} → ${tc.function.name})`
      );
    }
    if (match.function.arguments !== tc.function.arguments) {
      throw new Error(
        `Tool call id ${tc.id} reused with different arguments`
      );
    }
  }
}

/**
 * Assert that an error response body matches the OpenAI error envelope
 * (`{ error: { message, type, code } }`). `param` is optional.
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
  if (
    err.code !== null &&
    err.code !== undefined &&
    typeof err.code !== "string"
  ) {
    throw new Error("Error.code must be a string when present");
  }
}

function assertSearchFallbackInjected(request: ChatCompletionRequest): void {
  const note = firstSystemContentContaining(
    request.messages,
    "Web search was attempted but returned no usable results"
  );
  if (!note) {
    throw new Error(
      "Expected a system message with the empty-search fallback note"
    );
  }
  const userContent = lastUserContent(request.messages);
  if (userContent.startsWith("<search_results")) {
    throw new Error(
      "Fallback path must not prepend <search_results> to the last user message"
    );
  }
  const usageCount = countSystemMessagesContaining(request.messages, "<search_usage>");
  if (usageCount !== 0) {
    throw new Error(
      `Fallback path must not include <search_usage>, got ${usageCount}`
    );
  }
}
