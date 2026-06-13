// --- Capability Flags ---

export interface CapabilityFlags {
  search: boolean;
  reasoning: boolean;
  tools: boolean;
}

// --- Request Types ---

export interface FunctionDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
}

export interface WebSearchTool {
  type: "web_search";
  search_context_size?: "low" | "medium" | "high";
}

export interface FunctionTool {
  type: "function";
  function: FunctionDefinition;
}

export type Tool = WebSearchTool | FunctionTool;

export interface WebSearchOptions {
  search_context_size?: "low" | "medium" | "high";
}

export interface ToolChoiceNamed {
  type: "function";
  function: { name: string };
}

export type ToolChoice = "auto" | "required" | "none" | ToolChoiceNamed;

export interface MessageContentTextPart {
  type: "text";
  text: string;
}

export type MessageContent = string | MessageContentTextPart[];

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: MessageContent;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
  /**
   * Extracted chain-of-thought (G7). Populated by `transformResponse` when the
   * synthetic-reasoning path lifts a `<thinking>...</thinking>` block out of
   * `content`. Mirrors DeepSeek's native `reasoning_content` sidecar.
   */
  reasoning_content?: string;
}

export interface ToolCallFunction {
  name: string;
  arguments: string;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: ToolCallFunction;
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  tools?: Tool[];
  tool_choice?: ToolChoice;
  web_search_options?: WebSearchOptions;
  reasoning_effort?: "none" | "low" | "medium" | "high";
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  [key: string]: unknown;
}

// --- Response Types ---

export interface Choice {
  index: number;
  message: ChatMessage;
  finish_reason: string;
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Choice[];
  usage?: Usage;
}

// --- Sparse Capabilities (missing = false for native, missing = optional for required) ---

export type Capabilities = {
  search?: boolean;
  reasoning?: boolean;
  tools?: boolean;
};

// --- Model Profile ---

export interface ModelProfile {
  model_id: string;
  provider_id: string;
  native: Capabilities;
  /** Capability constraints: true = must be on, false = must be off, missing = optional */
  required?: Capabilities;
}
