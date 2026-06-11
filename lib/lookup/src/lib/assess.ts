import { createHash } from "node:crypto";
import type { Assessment } from "../types.js";
import { detectNumericOutlier } from "../outliers.js";
import type { CompleteClient } from "./complete-client.js";
import type { KeyStore } from "./store.js";

export interface AssessInput {
  key: string;
  prompt: string;
  model: string;
  requestId?: string;
}

export type AssessOutcome =
  | { ok: true; assessment: Assessment }
  | { ok: false; error: string };

export interface Assessor {
  /**
   * Run a single assessment: build a system prompt, call complete, parse
   * the JSON envelope, auto-flag numeric outliers, and persist. Returns
   * the recorded assessment or an error string. Never throws — failures
   * are returned, so callers (including `setImmediate` fire-and-forget
   * paths) can log structured outcomes instead of leaking unhandled
   * rejections.
   */
  assess(input: AssessInput): Promise<AssessOutcome>;
}

export interface AssessorDeps {
  store: KeyStore;
  complete: CompleteClient;
  /**
   * Log channel (pino-shaped). Used to emit a structured outcome line
   * per assessment so the fire-and-forget async path is observable.
   */
  log?: { info: (o: object, msg: string) => void; warn: (o: object, msg: string) => void; error: (o: object, msg: string) => void };
}

const SYSTEM_PROMPT = [
  "You answer questions with a single value, a confidence in [0,1], and a short reasoning.",
  "",
  "Reply with ONLY a JSON object on a single line — no markdown, no code fence, no commentary.",
  "Schema: {\"value\": <string>, \"confidence\": <number 0..1>, \"reasoning\": <string>}",
  "",
  "Rules:",
  "- `value` is always a string. If the answer is a number, render it as a string (e.g. \"8.86\").",
  "- `confidence` reflects how sure you are. Use 1.0 only for facts you are certain of.",
  "- `reasoning` is one or two sentences explaining how you arrived at the value.",
  "- If you cannot answer, return confidence 0 and a brief reason in `reasoning`.",
].join("\n");

interface ParsedAssessment {
  value: string;
  confidence: number;
  reasoning: string;
}

export function parseAssessmentJson(raw: string): ParsedAssessment | null {
  // Tolerate a leading/trailing markdown fence even though the system
  // prompt forbids it — models occasionally add one anyway.
  let s = raw.trim();
  if (s.startsWith("```")) {
    s = s.replace(/^```[a-zA-Z]*\n?/, "").replace(/```$/, "").trim();
  }
  let obj: unknown;
  try {
    obj = JSON.parse(s);
  } catch {
    return null;
  }
  if (typeof obj !== "object" || obj === null) return null;
  const o = obj as Record<string, unknown>;
  if (typeof o.value !== "string" || o.value.length === 0) return null;
  if (typeof o.confidence !== "number" || o.confidence < 0 || o.confidence > 1) {
    return null;
  }
  const reasoning = typeof o.reasoning === "string" ? o.reasoning : "";
  return { value: o.value, confidence: o.confidence, reasoning };
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export function createAssessor(deps: AssessorDeps): Assessor {
  const { store, complete, log } = deps;

  return {
    async assess(input) {
      try {
        // Persist the prompt to history first (idempotent on hash).
        const promptHash = sha256(input.prompt);
        await store.recordPrompt(input.key, input.prompt, promptHash);

        let result;
        try {
          result = await complete.chat({
            model: input.model,
            systemPrompt: SYSTEM_PROMPT,
            userPrompt: input.prompt,
            requestId: input.requestId,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          log?.warn({ key: input.key, err: msg }, "assess_complete_call_failed");
          return { ok: false, error: msg };
        }

        const parsed = parseAssessmentJson(result.content);
        if (!parsed) {
          log?.warn(
            { key: input.key, content_preview: result.content.slice(0, 200) },
            "assess_parse_failed",
          );
          return { ok: false, error: "Model output did not match the expected JSON envelope" };
        }

        // Auto-outlier vs the existing non-outlier numeric history.
        const prior = await store.listAssessments({ key: input.key, limit: 100, offset: 0 });
        const priorValues = prior.filter((a) => !a.isOutlier).map((a) => a.value);
        const isOutlier = detectNumericOutlier(parsed.value, priorValues);

        const assessment = await store.insertAssessment({
          key: input.key,
          value: parsed.value,
          confidence: parsed.confidence,
          source: "llm",
          model: result.modelReported ?? input.model,
          prompt: input.prompt,
          promptHash,
          reasoning: parsed.reasoning || null,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          // Tokens-only for v1; once a model price table exists, derive
          // cost_usd here from input/output tokens × per-model rates.
          costUsd: 0,
          latencyMs: result.latencyMs,
          isOutlier,
        });
        log?.info(
          {
            key: input.key,
            model: result.modelReported ?? input.model,
            input_tokens: result.inputTokens,
            output_tokens: result.outputTokens,
            confidence: parsed.confidence,
            is_outlier: isOutlier,
          },
          "assess_recorded",
        );
        return { ok: true, assessment };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log?.error({ key: input.key, err: msg }, "assess_unhandled_error");
        return { ok: false, error: msg };
      }
    },
  };
}
