import type {
  ChatCompletionRequest,
  ChatMessage,
  CapabilityFlags,
  FunctionTool,
  MessageContentTextPart,
} from "../types.js";

/**
 * Transform a request so that synthetic capabilities are replaced with
 * system-prompt instructions the target model can handle.
 *
 * Note: synthetic search is handled *upstream* by `applySyntheticSearch`
 * (src/search/executor.ts), which performs a Brave call, injects the results
 * into the prompt, and clears the `search` flag before this function runs.
 * Any lingering `web_search` tool or `web_search_options` from callers is
 * still stripped here defensively so downstream providers never see them.
 *
 * Simplified-surface contract (G11): `tool_choice` is removed unconditionally
 * — neither the synthetic nor the native dispatch path forwards it.
 */
export function transformRequest(
  request: ChatCompletionRequest,
  native: CapabilityFlags,
  requested: CapabilityFlags
): ChatCompletionRequest {
  const syntheticSearch = requested.search && !native.search;
  const syntheticReasoning = requested.reasoning && !native.reasoning;
  const syntheticTools = requested.tools && !native.tools;

  const hadToolChoice = request.tool_choice !== undefined;

  // Pass through unchanged only when there are no synthetic transformations
  // AND no `tool_choice` to strip.
  if (
    !syntheticSearch &&
    !syntheticReasoning &&
    !syntheticTools &&
    !hadToolChoice
  ) {
    return request;
  }

  const result: ChatCompletionRequest = { ...request };

  // G11: simplified-surface contract — never forward tool_choice.
  delete result.tool_choice;

  const injections: string[] = [];

  // --- Search synthetic ---
  // Results are injected upstream by applySyntheticSearch; here we only
  // defensively strip any search fields that somehow survived.
  if (syntheticSearch) {
    if (result.tools) {
      result.tools = result.tools.filter((t) => t.type !== "web_search");
      if (result.tools.length === 0) delete result.tools;
    }
    delete result.web_search_options;
  }

  // --- Reasoning synthetic ---
  if (syntheticReasoning) {
    delete result.reasoning_effort;
    result.max_tokens = 16384;
    result.messages = appendToLastUserMessage(
      result.messages,
      "Let's think step by step. " +
        "Put your reasoning inside <thinking>...</thinking> tags, " +
        "then give your final answer."
    );
  }

  // --- Tools synthetic ---
  if (syntheticTools) {
    const functionTools = (result.tools ?? []).filter(
      (t): t is FunctionTool => t.type === "function"
    );

    // Remove function tools from tools array
    if (result.tools) {
      result.tools = result.tools.filter((t) => t.type !== "function");
      if (result.tools.length === 0) delete result.tools;
    }

    const schemas = functionTools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      parameters: t.function.parameters,
    }));

    injections.push(
      "You have access to the following functions. To call a function, respond with a " +
        `<function_call>{"name": "function_name", "arguments": {...}}</function_call> block.\n\n` +
        "Available functions:\n" +
        JSON.stringify(schemas, null, 2)
    );
  }

  // --- Inject into system prompt ---
  if (injections.length > 0) {
    result.messages = injectSystemPrompt(result.messages, injections.join("\n\n"));
  }

  return result;
}

function injectSystemPrompt(
  messages: ChatMessage[],
  injection: string
): ChatMessage[] {
  const msgs = [...messages];
  const systemIdx = msgs.findIndex((m) => m.role === "system");

  if (systemIdx >= 0) {
    const existing = msgs[systemIdx];
    const currentContent =
      typeof existing.content === "string"
        ? existing.content
        : existing.content.map((p) => p.text).join("");
    msgs[systemIdx] = {
      ...existing,
      content: currentContent + "\n\n" + injection,
    };
  } else {
    msgs.unshift({ role: "system", content: injection });
  }

  return msgs;
}

/**
 * Append `suffix` to the last user message.
 *
 * G13: when content is array-shaped, preserve the array form (and any
 * non-text parts) by appending a new text part rather than flattening to
 * a string.
 */
function appendToLastUserMessage(
  messages: ChatMessage[],
  suffix: string
): ChatMessage[] {
  const msgs = [...messages];
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role !== "user") continue;
    const msg = msgs[i];
    if (typeof msg.content === "string") {
      msgs[i] = { ...msg, content: msg.content + " " + suffix };
    } else if (Array.isArray(msg.content)) {
      const newPart: MessageContentTextPart = {
        type: "text",
        text: " " + suffix,
      };
      msgs[i] = { ...msg, content: [...msg.content, newPart] };
    }
    break;
  }
  return msgs;
}
