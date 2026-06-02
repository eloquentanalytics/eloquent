import type { Backend } from "../types.js";
import { llmHandler } from "./llm_handler.js";
import { mirrorHandler } from "./mirror_handler.js";

export interface ReferenceBackendOptions {
  llm?: { model: string; apiKey?: string };
}

/**
 * The reference Backend: complete with exactly two tools — `mirror` ("echo") and
 * `llm` ("complete") — and their canonical descriptors. Enough to stand up the
 * entire surface fleet with no business logic.
 */
export function createReferenceBackend(opts: ReferenceBackendOptions = {}): Backend {
  const llm = opts.llm ?? { model: "gpt-4o-mini", apiKey: process.env.OPENAI_API_KEY };
  return {
    handlers: {
      mirror: mirrorHandler,
      llm: llmHandler(llm),
    },
    descriptors: {
      mirror: {
        name: "mirror",
        description: "Echo back the normalized tool_call and the inbound request shape.",
        inputSchema: { type: "object", additionalProperties: true },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      llm: {
        name: "llm",
        description: "Send the normalized tool_call args to an LLM and return its completion.",
        inputSchema: {
          type: "object",
          properties: { prompt: { type: "string", description: "The prompt to complete." } },
        },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
    },
  };
}

export const referenceBackend = createReferenceBackend();
