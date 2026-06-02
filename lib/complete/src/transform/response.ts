import { createHash } from "node:crypto";
import type {
  ChatCompletionResponse,
  CapabilityFlags,
  ChatMessage,
  MessageContentTextPart,
  ToolCall,
} from "../types.js";

const FUNCTION_CALL_RE =
  /<function_call>\s*(\{[\s\S]*?\})\s*<\/function_call>/g;

const SEARCH_QUERY_RE = /<search_query>[\s\S]*?<\/search_query>/g;

const THINKING_RE = /<thinking>([\s\S]*?)<\/thinking>/g;

/**
 * Transform a response so that synthetically-provided capabilities
 * are reconstructed into their proper OpenAI-format fields.
 *
 * Simplified-surface contract (G8): regardless of which dispatch path was
 * taken, the returned response carries at most one `tool_calls` entry per
 * choice. Native dispatch paths that would otherwise emit parallel calls
 * are trimmed to the first.
 */
export function transformResponse(
  response: ChatCompletionResponse,
  synthetic: CapabilityFlags
): ChatCompletionResponse {
  const result: ChatCompletionResponse = {
    ...response,
    choices: response.choices.map((choice) => {
      let message: ChatMessage = { ...choice.message };
      let finishReason = choice.finish_reason;

      // --- G7: extract synthetic reasoning from <thinking> blocks ---
      // Run before the tool branch so that a <thinking>...<function_call>
      // combo still hits the tool-extraction path with a cleaned content.
      if (synthetic.reasoning) {
        const flat = flattenContent(message.content);
        if (flat !== undefined) {
          const reasoning: string[] = [];
          let m: RegExpExecArray | null;
          const re = new RegExp(THINKING_RE.source, "g");
          while ((m = re.exec(flat)) !== null) reasoning.push(m[1].trim());
          if (reasoning.length > 0) {
            const stripped = flat.replace(THINKING_RE, "").trim();
            message = {
              ...message,
              content: rebuildContentWithText(message.content, stripped),
              reasoning_content: reasoning.join("\n\n"),
            };
          }
        }
      }

      // --- Reconstruct synthetic tool calls from <function_call> blocks ---
      if (synthetic.tools) {
        const flatContent = flattenContent(message.content);
        if (flatContent !== undefined) {
          const allCalls = extractFunctionCalls(flatContent);
          if (allCalls.length > 0) {
            // G8: simplified-surface contract — at most one tool_calls entry.
            const toolCalls = allCalls.slice(0, 1);
            const strippedFlat = flatContent.replace(FUNCTION_CALL_RE, "").trim();
            const newContent = rebuildContentWithText(message.content, strippedFlat);
            message = {
              ...message,
              content: newContent,
              tool_calls: toolCalls,
            };
            return {
              ...choice,
              message,
              finish_reason: "tool_calls",
            };
          }
        }
      }

      // --- G8 (native side): collapse parallel tool_calls ---
      // Even when synthetic.tools is false, the simplified surface allows at
      // most one tool call per assistant message.
      if (
        message.tool_calls &&
        message.tool_calls.length > 1
      ) {
        message = { ...message, tool_calls: message.tool_calls.slice(0, 1) };
      }

      // --- Synthetic search: strip stray <search_query> echoes. ---
      // The executor injects real results before the model runs, so the model
      // should not emit <search_query> blocks. Belt-and-braces per spec §5.5.
      if (synthetic.search) {
        const flat = flattenContent(message.content);
        if (flat !== undefined) {
          const stripped = flat.replace(SEARCH_QUERY_RE, "");
          if (stripped !== flat) {
            message = {
              ...message,
              content: rebuildContentWithText(message.content, stripped),
            };
          }
        }
      }

      return { ...choice, message, finish_reason: finishReason };
    }),
  };

  // Pass-through fast path: nothing changed structurally for any choice.
  if (
    !synthetic.tools &&
    !synthetic.search &&
    !synthetic.reasoning &&
    !response.choices.some(
      (c) => (c.message.tool_calls?.length ?? 0) > 1
    )
  ) {
    return response;
  }

  return result;
}

function extractFunctionCalls(content: string): ToolCall[] {
  const calls: ToolCall[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(FUNCTION_CALL_RE.source, "g");

  while ((match = re.exec(content)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      if (typeof parsed?.name !== "string") continue;
      const argsString = JSON.stringify(parsed.arguments ?? {});
      calls.push({
        id: syntheticToolCallId(parsed.name, argsString),
        type: "function",
        function: {
          name: parsed.name,
          arguments: argsString,
        },
      });
    } catch {
      // Skip malformed function calls
    }
  }

  return calls;
}

/**
 * G9: stable, content-addressed ID for a synthetic tool call.
 *
 * The ID is a short prefix of sha256(name + "\n" + canonicalArgs), where
 * `canonicalArgs` is the JSON string produced by re-serialising `arguments`
 * with sorted keys. The same (name, arguments) pair therefore produces the
 * same ID across turns, which is what the multi-turn rewriter needs to
 * thread an earlier tool_call id back to a later `role: "tool"` reply.
 */
export function syntheticToolCallId(name: string, argsString: string): string {
  const canonical = canonicaliseArgs(argsString);
  const hash = createHash("sha256")
    .update(`${name}\n${canonical}`)
    .digest("hex");
  return `call_synthetic_${hash.slice(0, 12)}`;
}

function canonicaliseArgs(argsString: string): string {
  try {
    return JSON.stringify(sortKeys(JSON.parse(argsString)));
  } catch {
    return argsString;
  }
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = sortKeys((value as Record<string, unknown>)[k]);
    }
    return sorted;
  }
  return value;
}

/**
 * Flatten message content for regex matching. Returns undefined if the
 * content is not present in a parseable form (e.g. provider-specific
 * non-text array parts).
 */
function flattenContent(content: ChatMessage["content"]): string | undefined {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((p): p is MessageContentTextPart => p?.type === "text")
      .map((p) => p.text)
      .join("");
  }
  return undefined;
}

/**
 * Replace the textual portion of a content value with `newText` while
 * preserving array shape and any non-text parts. For string content, returns
 * the string directly.
 */
function rebuildContentWithText(
  original: ChatMessage["content"],
  newText: string
): ChatMessage["content"] {
  if (typeof original === "string") return newText;
  if (!Array.isArray(original)) return newText;

  const replaced: MessageContentTextPart[] = [{ type: "text", text: newText }];
  const nonText = original.filter((p) => p?.type !== "text");
  // Keep textual replacement first, then any provider-specific parts.
  return [...replaced, ...(nonText as MessageContentTextPart[])];
}
