// Dedup phase of the list pipeline. See SPEC §4.2.
//
// Two-step funnel: a cheap normalized-string prefilter against existing
// confirmed items, then an LLM compare-and-decide call on any survivor
// whose prefilter found a near-match. No embedding tier (SPEC §1.4,
// §4.2: lists are small enough that the LLM call already covers the
// recall the embedding tier would buy).
//
// Per candidate:
//   1. Load the candidate row + active dedup prompt. If either is
//      missing, write 'unique' (defensive — don't block downstream) and
//      return ok=false with a clear error.
//   2. Pull the dedup pool, recompute normalized keys, keep matches
//      whose key equals the candidate's OR shares a >=6-char substring.
//   3. If zero survivors → write 'unique'.
//   4. Otherwise, send each (candidate, match) pair through complete
//      with the dedup prompt and a strict JSON envelope.
//   5. Aggregate: above-threshold same=true wins immediately as
//      'duplicate'; below-threshold same=true downgrades the
//      decision to 'ambiguous' (still proceeds to judging — the caller
//      decides); otherwise 'unique'.
//   6. Persist via store.updateCandidateDedup.
//
// dedupe() never throws. All failures are returned as ok=false
// outcomes so the caller's run loop can continue with the next
// candidate.

import type { JobsClient } from "./jobs-client.js";
import { normalize, sharesSubstring } from "./normalize.js";
import type { DedupPrefilterRow, ListStore } from "./store.js";

export interface DedupInput {
  slug: string;
  candidateId: string;
  requestId?: string;
  /**
   * Optional per-call cap for this invocation. When set, the effective
   * per-candidate pair-call limit becomes
   * `Math.min(maxPairsPerCandidate, maxPairs)`. Callers use this to
   * enforce a run-level total budget across all candidates (SPEC §6.3:
   * LIST_DEDUP_MAX_PAIRS caps pair calls per run, not candidates). If 0
   * or negative, no pair calls are made and pairCallsMade returns 0.
   */
  maxPairs?: number;
}

export interface DedupOutcome {
  ok: boolean;
  decision: "unique" | "duplicate" | "ambiguous";
  matchedItemId: string | null;
  reasoning: string | null;
  pairsChecked: number;
  /**
   * Total LLM pair calls issued by this invocation (successful calls
   * only — failed complete() calls are skipped and not counted here).
   * The run orchestrator uses this field to track the per-run pair-call
   * budget (LIST_DEDUP_MAX_PAIRS / SPEC §6.3).
   */
  pairCallsMade: number;
  costUsd: number;
  error?: string;
}

/**
 * Pino-shaped logger surface. Matches the subset used elsewhere in this
 * package (see `lib/logger.ts`) so the orchestrator's logger flows
 * through without adapters.
 */
export interface DedupLogger {
  warn?(obj: Record<string, unknown>, msg?: string): void;
  info?(obj: Record<string, unknown>, msg?: string): void;
  error?(obj: Record<string, unknown>, msg?: string): void;
  debug?(obj: Record<string, unknown>, msg?: string): void;
}

export interface DedupDeps {
  store: ListStore;
  complete: JobsClient;
  /** SPEC default `claude-sonnet-4` (LIST_DEDUP_MODEL). */
  model: string;
  /** SPEC default 0.7 (LIST_DEDUP_CONFIDENCE_THRESHOLD). */
  confidenceThreshold: number;
  /** Soft cap on prefilter survivors per candidate. Default 5. */
  maxPairsPerCandidate: number;
  log?: DedupLogger;
}

export interface Deduper {
  dedupe(input: DedupInput): Promise<DedupOutcome>;
}

const SYSTEM_PROMPT =
  "Answer JSON: {same: boolean, confidence: number 0..1, reasoning: string}. No markdown fence.";

const DEDUP_POOL_LIMIT = 500;

interface ParsedPairResponse {
  same: boolean;
  confidence: number;
  reasoning: string;
}

/**
 * Parse the strict `{same, confidence, reasoning}` envelope. Tolerates
 * a stray markdown fence even though the system prompt forbids it —
 * models occasionally emit one anyway. Returns null on any structural
 * problem; the caller skips the pair and continues.
 */
export function parseDedupPairJson(raw: string): ParsedPairResponse | null {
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
  if (typeof o.same !== "boolean") return null;
  if (typeof o.confidence !== "number" || o.confidence < 0 || o.confidence > 1) {
    return null;
  }
  const reasoning = typeof o.reasoning === "string" ? o.reasoning : "";
  return { same: o.same, confidence: o.confidence, reasoning };
}

interface PrefilterCandidate {
  row: DedupPrefilterRow;
  normalizedKey: string;
}

/**
 * Apply the SPEC §4.2 prefilter against an already-loaded pool:
 * keep rows whose normalized key equals the candidate's OR shares a
 * substring of length >= 6. The pool is assumed newest-first (the
 * store contract on `listConfirmedForDedup`), so slicing from the
 * front of the survivor list keeps the newest hits — which is what
 * the SPEC asks for when the soft cap kicks in.
 */
export function prefilter(
  candidateNormalizedKey: string,
  pool: DedupPrefilterRow[],
  cap: number,
): PrefilterCandidate[] {
  const out: PrefilterCandidate[] = [];
  for (const row of pool) {
    const key = normalize(row.label);
    const exact = key === candidateNormalizedKey && key.length > 0;
    const overlap = sharesSubstring(candidateNormalizedKey, key, 6);
    if (exact || overlap) {
      out.push({ row, normalizedKey: key });
      if (out.length >= cap) break;
    }
  }
  return out;
}

function buildPairUserPrompt(
  dedupPrompt: string,
  candidate: { label: string; body: string | null },
  match: DedupPrefilterRow,
): string {
  const aBody = candidate.body ? "\n" + candidate.body : "";
  const bUrl = match.sourceUrl ? "\nB url: " + match.sourceUrl : "";
  return `${dedupPrompt}\n\nA: ${candidate.label}${aBody}\nB: ${match.label}${bUrl}\n\nAre A and B the same thing?`;
}

/**
 * Defensive: write 'unique' so the candidate isn't stuck. Swallow any
 * write error — if the store itself is broken the caller will see it
 * on the next operation; we don't want a logging failure to mask the
 * original error path.
 */
async function writeUniqueFallback(
  store: ListStore,
  candidateId: string,
  log: DedupLogger | undefined,
): Promise<void> {
  try {
    await store.updateCandidateDedup(candidateId, "unique", null, null);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log?.warn?.(
      { candidate_id: candidateId, err: msg },
      "dedup_fallback_write_failed",
    );
  }
}

function failure(
  error: string,
  pairsChecked: number = 0,
): DedupOutcome {
  return {
    ok: false,
    decision: "unique",
    matchedItemId: null,
    reasoning: null,
    pairsChecked,
    pairCallsMade: pairsChecked,
    costUsd: 0,
    error,
  };
}

export function createDeduper(deps: DedupDeps): Deduper {
  const { store, complete, model, confidenceThreshold, maxPairsPerCandidate, log } = deps;
  // Per-candidate soft cap from config. May be further narrowed by the
  // per-invocation input.maxPairs budget passed from the run orchestrator.
  const cap = Math.max(1, maxPairsPerCandidate);

  return {
    async dedupe(input) {
      // 1. Load candidate + active dedup prompt.
      let candidate;
      try {
        candidate = await store.getCandidate(input.candidateId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log?.warn?.(
          { candidate_id: input.candidateId, err: msg },
          "dedup_get_candidate_failed",
        );
        return failure(`failed to load candidate: ${msg}`);
      }
      if (!candidate) {
        log?.warn?.(
          { candidate_id: input.candidateId },
          "dedup_candidate_not_found",
        );
        return failure("candidate not found");
      }
      if (candidate.slug !== input.slug) {
        log?.warn?.(
          {
            candidate_id: input.candidateId,
            expected_slug: input.slug,
            actual_slug: candidate.slug,
          },
          "dedup_slug_mismatch",
        );
        await writeUniqueFallback(store, input.candidateId, log);
        return failure("candidate slug mismatch");
      }

      let dedupPrompt: string | null = null;
      try {
        const prompts = await store.getActivePrompts(input.slug);
        dedupPrompt = prompts.dedup ?? null;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log?.warn?.(
          { slug: input.slug, err: msg },
          "dedup_get_active_prompts_failed",
        );
        await writeUniqueFallback(store, input.candidateId, log);
        return failure(`failed to load active prompts: ${msg}`);
      }
      if (!dedupPrompt || dedupPrompt.trim().length === 0) {
        log?.warn?.(
          { slug: input.slug, candidate_id: input.candidateId },
          "dedup_active_prompt_missing",
        );
        await writeUniqueFallback(store, input.candidateId, log);
        return failure("active dedup prompt is not set");
      }

      // 2. Prefilter the dedup pool.
      let pool: DedupPrefilterRow[];
      try {
        pool = await store.listConfirmedForDedup(input.slug, DEDUP_POOL_LIMIT);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log?.warn?.(
          { slug: input.slug, err: msg },
          "dedup_load_pool_failed",
        );
        await writeUniqueFallback(store, input.candidateId, log);
        return failure(`failed to load dedup pool: ${msg}`);
      }

      // Effective per-candidate pair-call limit: the configured cap further
      // narrowed by the caller's run-level budget (input.maxPairs). A value
      // of 0 means the budget is exhausted — skip all pair calls for this
      // candidate and return unique (no store write yet; the run orchestrator
      // will not dedup this candidate this run).
      const effectiveCap =
        input.maxPairs !== undefined
          ? Math.min(cap, Math.max(0, input.maxPairs))
          : cap;

      const survivors = prefilter(candidate.normalizedKey, pool, effectiveCap);

      // 3. Zero prefilter survivors (or effectiveCap=0) → unique.
      if (survivors.length === 0) {
        try {
          await store.updateCandidateDedup(input.candidateId, "unique", null, null);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          log?.warn?.(
            { candidate_id: input.candidateId, err: msg },
            "dedup_persist_unique_failed",
          );
          return failure(`failed to persist unique decision: ${msg}`, 0);
        }
        return {
          ok: true,
          decision: "unique",
          matchedItemId: null,
          reasoning: null,
          pairsChecked: 0,
          pairCallsMade: 0,
          costUsd: 0,
        };
      }

      // 4. Compare-and-decide per pair.
      let pairsChecked = 0;
      let duplicateMatchId: string | null = null;
      let duplicateReasoning: string | null = null;
      let ambiguousMatchId: string | null = null;
      let ambiguousReasoning: string | null = null;

      for (const survivor of survivors) {
        const userPrompt = buildPairUserPrompt(
          dedupPrompt,
          { label: candidate.label, body: candidate.body },
          survivor.row,
        );

        let result;
        try {
          result = await complete.chat({
            model,
            systemPrompt: SYSTEM_PROMPT,
            userPrompt,
            requestId: input.requestId,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          log?.warn?.(
            {
              candidate_id: input.candidateId,
              match_id: survivor.row.id,
              err: msg,
            },
            "dedup_complete_call_failed",
          );
          // Skip this pair and continue with the rest.
          continue;
        }

        pairsChecked += 1;

        const parsed = parseDedupPairJson(result.content);
        if (!parsed) {
          log?.warn?.(
            {
              candidate_id: input.candidateId,
              match_id: survivor.row.id,
              content_preview: result.content.slice(0, 200),
            },
            "dedup_parse_failed",
          );
          continue;
        }

        // 5. Aggregate.
        if (parsed.same && parsed.confidence >= confidenceThreshold) {
          duplicateMatchId = survivor.row.id;
          duplicateReasoning = parsed.reasoning || null;
          // Above-threshold hit short-circuits — SPEC §4.2 step 4.
          break;
        }
        if (parsed.same && ambiguousMatchId === null) {
          ambiguousMatchId = survivor.row.id;
          ambiguousReasoning = parsed.reasoning || null;
        }
      }

      let decision: "unique" | "duplicate" | "ambiguous";
      let matchedItemId: string | null;
      let reasoning: string | null;
      if (duplicateMatchId !== null) {
        decision = "duplicate";
        matchedItemId = duplicateMatchId;
        reasoning = duplicateReasoning;
      } else if (ambiguousMatchId !== null) {
        decision = "ambiguous";
        matchedItemId = ambiguousMatchId;
        reasoning = ambiguousReasoning;
      } else {
        decision = "unique";
        matchedItemId = null;
        reasoning = null;
      }

      // 7. Persist.
      try {
        await store.updateCandidateDedup(
          input.candidateId,
          decision,
          matchedItemId,
          reasoning,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log?.warn?.(
          { candidate_id: input.candidateId, err: msg },
          "dedup_persist_decision_failed",
        );
        return failure(`failed to persist dedup decision: ${msg}`, pairsChecked);
      }

      return {
        ok: true,
        decision,
        matchedItemId,
        reasoning,
        pairsChecked,
        pairCallsMade: pairsChecked,
        // v1: token cost not yet derived. The pipeline driver will sum
        // run-level cost from a model price table once it exists.
        costUsd: 0,
      };
    },
  };
}
