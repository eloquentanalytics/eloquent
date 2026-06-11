import type { CompleteClient } from "./complete-client.js";

/**
 * Multi-model consensus ("polls") client.
 *
 * ---------------------------------------------------------------------------
 * v1 implementation note
 * ---------------------------------------------------------------------------
 * SPEC §4.3 ("submit a polls request") describes a panel-of-models judgement
 * step. The dedicated `lib/polls` HTTP service exists, but its panel API
 * (POST /api/poll) is still evolving — the request envelope, the panel
 * definition format, and the response shape have all churned across recent
 * iterations. Coupling `list` to that contract today would force lockstep
 * redeploys every time polls renames a field.
 *
 * Instead, v1 satisfies the *pattern* — multi-model fan-out plus tally — by
 * issuing N parallel `CompleteClient.chat()` calls against a configurable
 * model list and parsing a small JSON envelope out of each response. This is
 * functionally equivalent to what `lib/polls` does internally, just inlined
 * into the caller.
 *
 * MIGRATION: when `lib/polls`'s POST /api/poll contract stabilises, swap the
 * body of `fanOut` for a single HTTP call to that endpoint and translate the
 * panel response into `VoteOutcome[]`. The exported types here
 * (`JudgePromptInput`, `VoteOutcome`, `PollsClient`) are the seam — keep them
 * stable so callers don't have to change.
 * ---------------------------------------------------------------------------
 */

export interface JudgePromptInput {
  systemPrompt: string;
  userPrompt: string;
  requestId?: string;
}

export interface VoteOutcome {
  model: string;
  verdict: "yes" | "no";
  confidence: number;
  reasoning: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  /** 0 in v1 — fill in when the model price table lands. */
  costUsd: number;
}

export interface PollsClient {
  fanOut(input: JudgePromptInput): Promise<VoteOutcome[]>;
}

export interface PollsClientOptions {
  complete: CompleteClient;
  models: string[];
  /** Optional logger seam; defaults to console.warn for dropped votes. */
  logger?: { warn(message: string, meta?: unknown): void };
}

interface JudgeEnvelope {
  verdict: "yes" | "no";
  confidence: number;
  reasoning: string;
}

/**
 * Strip an optional leading markdown fence (```json ... ``` or ``` ... ```)
 * before JSON.parse. Models routinely wrap structured output in a fence even
 * when asked not to.
 */
function stripFence(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  // Drop the opening fence line (``` or ```json) and the trailing ```.
  const withoutOpen = trimmed.replace(/^```[a-zA-Z0-9_-]*\s*\n?/, "");
  const withoutClose = withoutOpen.replace(/\n?```\s*$/, "");
  return withoutClose.trim();
}

function parseEnvelope(raw: string): JudgeEnvelope {
  const parsed = JSON.parse(stripFence(raw)) as unknown;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("judge envelope is not an object");
  }
  const obj = parsed as Record<string, unknown>;
  const verdict = obj.verdict;
  const confidence = obj.confidence;
  const reasoning = obj.reasoning;
  if (verdict !== "yes" && verdict !== "no") {
    throw new Error(`judge envelope verdict invalid: ${String(verdict)}`);
  }
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new Error(`judge envelope confidence out of range: ${String(confidence)}`);
  }
  if (typeof reasoning !== "string") {
    throw new Error("judge envelope reasoning is not a string");
  }
  return { verdict, confidence, reasoning };
}

/**
 * Create a polls client.
 *
 * `fanOut` issues one CompleteClient.chat() per configured model in parallel
 * (Promise.all over the model list) using the same system + user prompt.
 *
 * Error policy: a single model failure — HTTP error, empty content, JSON parse
 * failure, or schema-shape mismatch on the envelope — drops that vote from
 * the panel. The remaining models' votes are still returned. fanOut never
 * throws; if every model fails, it returns an empty array. Each dropped vote
 * is logged via the supplied logger (or console.warn) so the caller can spot
 * a panel that's silently down to one survivor.
 */
export function createPollsClient(opts: PollsClientOptions): PollsClient {
  const logger = opts.logger ?? { warn: (msg: string, meta?: unknown) => console.warn(msg, meta ?? "") };

  return {
    async fanOut(input) {
      const settled = await Promise.all(
        opts.models.map(async (model): Promise<VoteOutcome | null> => {
          try {
            const result = await opts.complete.chat({
              model,
              systemPrompt: input.systemPrompt,
              userPrompt: input.userPrompt,
              requestId: input.requestId,
            });
            const envelope = parseEnvelope(result.content);
            return {
              model,
              verdict: envelope.verdict,
              confidence: envelope.confidence,
              reasoning: envelope.reasoning,
              inputTokens: result.inputTokens,
              outputTokens: result.outputTokens,
              latencyMs: result.latencyMs,
              costUsd: 0,
            };
          } catch (err) {
            logger.warn(`polls: dropping vote from model ${model}`, {
              error: err instanceof Error ? err.message : String(err),
              requestId: input.requestId,
            });
            return null;
          }
        }),
      );
      return settled.filter((v): v is VoteOutcome => v !== null);
    },
  };
}
