/**
 * Queue-based wrapper for dialai's callLlmWithTools function.
 * Replaces direct OpenRouter API calls with EloquentProxy queue client.
 */

import { submitAndAwaitChatCompletion } from "../eloquent-queue-client.js";
import type { ChatMessage, ToolDefinition } from "../eloquent-queue-client.js";

/**
 * LLM audit context (matches dialai signature).
 */
export interface LlmAuditContext {
  surface?: string;
  userId?: string;
  [key: string]: unknown;
}

/**
 * Tool call result (matches dialai's return type).
 */
export interface ToolCallResult {
  name: string;
  arguments: Record<string, unknown>;
  reasoning: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

/**
 * Error thrown when model doesn't call the expected tool.
 */
export class NoToolCallError extends Error {
  constructor(
    public readonly content: string,
    public readonly usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    }
  ) {
    super("Model did not call the expected tool");
    this.name = "NoToolCallError";
  }
}

/**
 * Convert dialai tool format to OpenAI tool format.
 * Handles both cases:
 *   1. Already OpenAI format (from buildToolsFromTransitions): { type: "function", function: { name, ... } }
 *   2. Simple format: { name, description, input_schema }
 */
function convertToolsToOpenAI(dialTools: unknown[]): ToolDefinition[] {
  return dialTools.map((tool) => {
    const t = tool as Record<string, unknown>;

    // Already in OpenAI format — pass through
    if (t.type === "function" && t.function && typeof (t.function as Record<string, unknown>).name === "string") {
      return t as unknown as ToolDefinition;
    }

    // Simple format — wrap into OpenAI structure
    return {
      type: "function" as const,
      function: {
        name: t.name as string,
        description: t.description as string | undefined,
        parameters: (t.input_schema ?? t.parameters) as Record<string, unknown>,
      },
    };
  });
}

/**
 * Call LLM with tools using EloquentProxy queue client.
 * Drop-in replacement for dialai's callLlmWithTools function.
 *
 * @param modelId - Full model ID (e.g., "direct_anthropic::anthropic::anthropic::claude-sonnet-4-5-20250929")
 * @param systemMessage - System prompt
 * @param userMessage - User message
 * @param tools - Tool definitions (dialai format)
 * @param auditContext - Optional audit context for logging
 * @returns Tool call result with name, arguments, reasoning, and usage
 */
export async function callLlmWithTools(
  modelId: string,
  systemMessage: string,
  userMessage: string,
  tools: unknown[],
  auditContext?: LlmAuditContext
): Promise<ToolCallResult> {
  // Convert tools to OpenAI format
  const openAITools = convertToolsToOpenAI(tools);

  // Build messages
  const messages: ChatMessage[] = [
    { role: "system", content: systemMessage },
    { role: "user", content: userMessage },
  ];

  // Submit to queue and await completion
  const response = await submitAndAwaitChatCompletion({
    model: modelId,
    messages,
    tools: openAITools,
    tool_choice: "required",
    temperature: 0,
  });

  const message = response.choices[0]?.message;
  if (!message) {
    throw new Error("No message in response");
  }

  // Check for tool calls
  const toolCalls = message.tool_calls;
  if (!toolCalls || toolCalls.length === 0) {
    // Model didn't call a tool, throw NoToolCallError (matches dialai behavior)
    throw new NoToolCallError(message.content ?? "", response.usage);
  }

  const toolCall = toolCalls[0];
  const parsedArgs = JSON.parse(toolCall.function.arguments) as Record<string, unknown>;

  return {
    name: toolCall.function.name,
    arguments: parsedArgs,
    reasoning: message.content ?? "",
    usage: response.usage,
  };
}

/**
 * Simple LLM call without tools (for completeness).
 * Not currently used in poll execution, but provided for compatibility.
 */
export async function callLlm(
  modelId: string,
  systemMessage: string,
  userMessage: string,
  auditContext?: LlmAuditContext
): Promise<{
  content: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}> {
  const messages: ChatMessage[] = [
    { role: "system", content: systemMessage },
    { role: "user", content: userMessage },
  ];

  const response = await submitAndAwaitChatCompletion({
    model: modelId,
    messages,
    temperature: 0,
  });

  const message = response.choices[0]?.message;
  if (!message) {
    throw new Error("No message in response");
  }

  return {
    content: message.content ?? "",
    usage: response.usage,
  };
}
