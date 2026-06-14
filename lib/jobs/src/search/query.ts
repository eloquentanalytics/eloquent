import type { ChatCompletionRequest, ChatMessage } from "../types.js";

const MAX_LEN = 400;

/**
 * Derive a search query from the caller's request.
 *
 * Strategy: take the last user message, flatten array-form content to plain
 * text, collapse whitespace, and truncate to 400 chars on a word boundary.
 *
 * Returns an empty string when no user message exists or its content is empty
 * after normalization. Callers should treat an empty query as "skip search".
 */
export function deriveQuery(request: ChatCompletionRequest): string {
  const lastUser = findLastUserMessage(request.messages);
  if (!lastUser) return "";

  const text = flattenContent(lastUser).replace(/\s+/g, " ").trim();
  if (!text) return "";

  return truncateOnWordBoundary(text, MAX_LEN);
}

function findLastUserMessage(messages: ChatMessage[]): ChatMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return messages[i];
  }
  return undefined;
}

function flattenContent(message: ChatMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content.map((p) => p.text).join(" ");
}

function truncateOnWordBoundary(s: string, max: number): string {
  if (s.length <= max) return s;
  const slice = s.slice(0, max);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace <= 0) return slice;
  return slice.slice(0, lastSpace);
}
