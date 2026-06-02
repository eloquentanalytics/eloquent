import { BackendError } from "../errors.js";
import type { ToolCall, ToolHandler } from "../types.js";

interface LlmArgs {
  prompt?: string;
  question?: string;
  [key: string]: unknown;
}

function extractPrompt(call: ToolCall): string {
  const args = (call.args ?? {}) as LlmArgs;
  if (typeof args.prompt === "string") return args.prompt;
  if (typeof args.question === "string") return args.question;
  return JSON.stringify(args);
}

/** Offline fabricator: a plausible-looking completion derived from the call. */
function fabricate(call: ToolCall, model: string): unknown {
  const prompt = extractPrompt(call);
  return {
    model,
    tool: call.tool,
    completion: `Based on "${prompt.slice(0, 200)}", a reasonable answer is that it depends on the specifics, but the most defensible position is the pragmatic one.`,
    hallucinated: true,
  };
}

/**
 * "complete" — sends the normalized tool_call args to an LLM and returns the
 * model's response. With no apiKey it fabricates a plausible answer, proving a
 * route can be live before any real implementation exists.
 */
export function llmHandler(opts: { model: string; apiKey?: string }): ToolHandler {
  return async (call: ToolCall): Promise<unknown> => {
    if (!opts.apiKey) {
      return fabricate(call, opts.model);
    }

    let res: Response;
    try {
      res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${opts.apiKey}`,
        },
        body: JSON.stringify({
          model: opts.model,
          messages: [{ role: "user", content: extractPrompt(call) }],
        }),
      });
    } catch (err) {
      throw new BackendError(`LLM backend unreachable: ${(err as Error).message}`, 502);
    }

    if (!res.ok) {
      throw new BackendError(`LLM backend returned ${res.status}`, res.status >= 500 ? res.status : 502);
    }

    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return {
      model: opts.model,
      tool: call.tool,
      completion: data.choices?.[0]?.message?.content ?? "",
      hallucinated: false,
    };
  };
}
