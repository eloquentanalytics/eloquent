import type {
  CapabilityFlags,
  ChatCompletionRequest,
  ChatMessage,
  MessageContentTextPart,
} from "../types.js";
import { syntheticToolCallId } from "./response.js";

/**
 * G9: multi-turn synthetic tool follow-up.
 *
 * When the caller sends back a conversation that includes a
 * `role: "tool"` message and the model is on the synthetic-tools path
 * (`requested.tools && !native.tools`), the assistant turns that originally
 * produced `tool_calls` and the subsequent `role: "tool"` turns have to be
 * rewritten into a shape the non-tool-native model understands:
 *
 *   - `assistant` with `tool_calls` → flat `assistant` with one
 *     `<function_call>{…}</function_call>` block per call (simplified surface
 *     keeps this to one entry per assistant turn).
 *   - `role: "tool"` → `role: "user"` with a
 *     `<function_result name="…" id="…">…</function_result>` envelope.
 *
 * When dispatch is native (or tools were not requested) this is a no-op;
 * the orchestrator forwards the conversation verbatim so providers that
 * understand `tool_calls` / `role: "tool"` see their canonical shape.
 */
export function transformConversation(
  request: ChatCompletionRequest,
  native: CapabilityFlags,
  requested: CapabilityFlags
): ChatCompletionRequest {
  const synthetic = requested.tools && !native.tools;
  if (!synthetic) return request;

  const rewritten: ChatMessage[] = [];
  for (const msg of request.messages) {
    if (msg.role === "assistant" && msg.tool_calls?.length) {
      rewritten.push(rewriteAssistantWithToolCalls(msg));
      continue;
    }
    if (msg.role === "tool") {
      rewritten.push(rewriteToolResult(msg, request.messages));
      continue;
    }
    rewritten.push(msg);
  }

  return { ...request, messages: rewritten };
}

function rewriteAssistantWithToolCalls(msg: ChatMessage): ChatMessage {
  const base = flattenContent(msg.content) ?? "";
  const blocks = (msg.tool_calls ?? []).map((tc) => {
    const parsedArgs = safeParseArgs(tc.function.arguments);
    return `<function_call>${JSON.stringify({
      name: tc.function.name,
      arguments: parsedArgs,
    })}</function_call>`;
  });
  const joined = blocks.join("\n");
  const content = base ? `${base}\n${joined}` : joined;
  return { role: "assistant", content };
}

function rewriteToolResult(
  msg: ChatMessage,
  allMessages: ChatMessage[]
): ChatMessage {
  const id = msg.tool_call_id ?? "";
  const name = lookupToolName(allMessages, id) ?? "";
  const body = flattenContent(msg.content) ?? "";
  const envelope =
    `<function_result name="${name}" id="${id}">\n` +
    `${body}\n` +
    `</function_result>`;
  return { role: "user", content: envelope };
}

function lookupToolName(
  messages: ChatMessage[],
  toolCallId: string
): string | undefined {
  for (const m of messages) {
    if (m.role !== "assistant" || !m.tool_calls) continue;
    for (const tc of m.tool_calls) {
      if (tc.id === toolCallId) return tc.function.name;
    }
  }
  return undefined;
}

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

function safeParseArgs(argsString: string): unknown {
  try {
    return JSON.parse(argsString);
  } catch {
    return {};
  }
}

export { syntheticToolCallId };
