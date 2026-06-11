// Judging phase — SPEC §4.3.
//
// For each candidate that survived dedup (`unique` or `ambiguous`),
// fan out a polls request to a panel of judges, tally their verdicts,
// and promote the candidate to an items row with status confirmed,
// pending, or rejected per the consensus rule.
//
// Pure orchestration. All I/O goes through the injected ListStore and
// PollsClient seams so this module is testable with in-memory fakes.
//
// SPEC §4.3 decision table (panelSize = 3 default):
//   3/3 yes AND avgConfidence >= acceptThreshold → accept (confirmed)
//   3/3 yes AND avgConfidence <  acceptThreshold → escalate (pending)
//   2/3 yes (any confidence)                     → escalate (pending)
//   ≤ 1/3 yes (any confidence)                   → reject  (rejected)
//
// The polls client drops malformed votes silently (returns FEWER than
// panelSize entries). When that happens we cannot run the full
// 3-of-3 rule, so we degrade safely: a survivor count below 2 means
// we have no panel and we escalate; with ≥2 survivors we require
// unanimity among returned votes to accept, otherwise escalate. This
// keeps the asymmetric "single no blocks acceptance" property even
// when the panel is partially down.
//
// Never throws — unexpected failures are caught and returned as
// ok=false with a string error.

import { assembleExampleBlocks, type ExampleEntry } from "./example-block.js";
import type { PollsClient, VoteOutcome } from "./polls-client.js";
import type { ListStore } from "./store.js";
import type { CandidateRecord, ItemRecord, JudgeDecision } from "../types.js";

export interface JudgeInput {
  slug: string;
  candidateId: string;
  requestId?: string;
}

export interface JudgeLogger {
  debug?(obj: unknown, msg?: string): void;
  info?(obj: unknown, msg?: string): void;
  warn?(obj: unknown, msg?: string): void;
  error?(obj: unknown, msg?: string): void;
}

export interface JudgeDeps {
  store: ListStore;
  /**
   * Multi-model fan-out. In v1 this is N parallel `complete` calls
   * under the hood (see polls-client.ts) — the seam is stable so the
   * caller can swap in the real `lib/polls` HTTP client later.
   */
  polls: PollsClient;
  /**
   * LIST_JUDGE_PANEL_SIZE. Informs prompt construction and the
   * decision-rule comparison. The actual panel that votes is whatever
   * `polls.fanOut` returns (a subset if some models drop).
   */
  panelSize: number;
  /** LIST_JUDGE_ACCEPT_THRESHOLD — avg-confidence floor for accept. */
  acceptThreshold: number;
  /** LIST_PROMPT_POSITIVE_K — few-shot positive cap. */
  positiveLimit: number;
  /** LIST_PROMPT_NEGATIVE_K — few-shot negative cap. */
  negativeLimit: number;
  /** LIST_PROMPT_EXAMPLES_CHAR_BUDGET — combined char budget. */
  charBudget: number;
  log?: JudgeLogger;
}

export interface JudgeOutcome {
  ok: boolean;
  decision: JudgeDecision;
  yesCount: number;
  noCount: number;
  avgConfidence: number | null;
  promotedItemId: string | null;
  costUsd: number;
  error?: string;
}

const SYSTEM_PROMPT =
  "You are one judge on a panel. Reply with ONLY JSON: " +
  "{verdict: 'yes'|'no', confidence: number 0..1, reasoning: string}. " +
  "No markdown fence.";

function buildCandidateLines(candidate: CandidateRecord): string {
  const lines: string[] = [`Label: ${candidate.label}`];
  if (candidate.body && candidate.body.trim().length > 0) {
    lines.push(`Body: ${candidate.body}`);
  }
  if (candidate.sourceUrl && candidate.sourceUrl.trim().length > 0) {
    lines.push(`Source: ${candidate.sourceUrl}`);
  }
  return lines.join("\n");
}

function buildUserPrompt(
  definitionPrompt: string,
  positivesBlock: string,
  negativesBlock: string,
  candidate: CandidateRecord,
): string {
  const blocks: string[] = [definitionPrompt];
  if (positivesBlock.length > 0) blocks.push(positivesBlock);
  if (negativesBlock.length > 0) blocks.push(negativesBlock);
  blocks.push(`Candidate:\n${buildCandidateLines(candidate)}`);
  blocks.push("Does this candidate belong on the list?");
  return blocks.join("\n\n");
}

function decide(
  yesCount: number,
  totalVotes: number,
  avgConfidence: number | null,
  panelSize: number,
  acceptThreshold: number,
): JudgeDecision {
  // Full panel returned: apply SPEC §4.3 table verbatim.
  if (totalVotes >= panelSize) {
    if (yesCount === panelSize) {
      if (avgConfidence !== null && avgConfidence >= acceptThreshold) {
        return "accept";
      }
      return "escalate";
    }
    if (yesCount === panelSize - 1) return "escalate";
    if (yesCount <= 1) return "reject";
    // Catch-all (e.g. panelSize ≥ 5 with middle yesCount): escalate.
    return "escalate";
  }

  // Degraded panel: some models dropped at the polls layer. We cannot
  // run "3/3" semantics with <3 votes. Be conservative:
  //   - 0 or 1 surviving votes → escalate (no real panel).
  //   - ≥ 2 survivors and ALL voted yes with avg confidence ≥
  //     threshold → still escalate (we won't auto-accept on a partial
  //     panel; user has to confirm).
  //   - any "no" → that single "no" is enough to escalate.
  //
  // The only short-circuit is yesCount ≤ 1 with totalVotes ≥ 3, which
  // can't happen in the degraded branch (totalVotes < panelSize ≤ 3),
  // so we never auto-reject on a degraded panel either.
  return "escalate";
}

export function createJudger(deps: JudgeDeps): {
  judge(input: JudgeInput): Promise<JudgeOutcome>;
} {
  const { store, polls, panelSize, acceptThreshold, positiveLimit, negativeLimit, charBudget, log } = deps;

  return {
    async judge(input: JudgeInput): Promise<JudgeOutcome> {
      try {
        // 1. Load candidate.
        const candidate = await store.getCandidate(input.candidateId);
        if (!candidate) {
          return {
            ok: false,
            decision: "escalate",
            yesCount: 0,
            noCount: 0,
            avgConfidence: null,
            promotedItemId: null,
            costUsd: 0,
            error: `candidate not found: ${input.candidateId}`,
          };
        }
        if (candidate.slug !== input.slug) {
          return {
            ok: false,
            decision: "escalate",
            yesCount: 0,
            noCount: 0,
            avgConfidence: null,
            promotedItemId: null,
            costUsd: 0,
            error: `candidate slug mismatch: ${candidate.slug} vs ${input.slug}`,
          };
        }

        // 2. Load active prompts. The definition prompt is the primary
        //    frame for judging.
        const activePrompts = await store.getActivePrompts(input.slug);
        const definitionPrompt = activePrompts.definition;
        if (!definitionPrompt) {
          return {
            ok: false,
            decision: "escalate",
            yesCount: 0,
            noCount: 0,
            avgConfidence: null,
            promotedItemId: null,
            costUsd: 0,
            error: "active definition prompt missing",
          };
        }

        // 3. Build few-shot example blocks from recent positive/negative
        //    feedback.
        const positiveFeedback = await store.listRecentFeedback(input.slug, "positive", positiveLimit);
        const negativeFeedback = await store.listRecentFeedback(input.slug, "negative", negativeLimit);
        const positiveExamples: ExampleEntry[] = positiveFeedback.map((row) => ({
          label: row.item.label,
          reason: row.event.reason,
        }));
        const negativeExamples: ExampleEntry[] = negativeFeedback.map((row) => ({
          label: row.item.label,
          reason: row.event.reason,
        }));
        const blocks = assembleExampleBlocks({
          positiveExamples,
          negativeExamples,
          positiveLimit,
          negativeLimit,
          charBudget,
        });

        // 4. Compose prompts and fan out.
        const userPrompt = buildUserPrompt(definitionPrompt, blocks.positives, blocks.negatives, candidate);
        const votes = await polls.fanOut({
          systemPrompt: SYSTEM_PROMPT,
          userPrompt,
          requestId: input.requestId,
        });

        // 5. Persist each surviving vote.
        let costUsd = 0;
        for (const vote of votes) {
          costUsd += vote.costUsd;
          await store.insertVote({
            candidateId: candidate.id,
            model: vote.model,
            verdict: vote.verdict,
            confidence: vote.confidence,
            reasoning: vote.reasoning,
            inputTokens: vote.inputTokens,
            outputTokens: vote.outputTokens,
            costUsd: vote.costUsd,
            latencyMs: vote.latencyMs,
          });
        }

        // 6. Aggregate.
        const tally = tallyVotes(votes);
        const decision = decide(
          tally.yesCount,
          votes.length,
          tally.avgConfidence,
          panelSize,
          acceptThreshold,
        );

        if (votes.length < panelSize) {
          log?.warn?.(
            {
              candidateId: candidate.id,
              slug: candidate.slug,
              panelSize,
              survivors: votes.length,
              decision,
              requestId: input.requestId,
            },
            "list.judge: degraded panel — falling back to escalate semantics",
          );
        }

        // 7. Promote candidate to an items row in the matching status.
        const promotionStatus = decision === "accept"
          ? "confirmed"
          : decision === "escalate"
          ? "pending"
          : "rejected";

        let promoted: ItemRecord;
        try {
          promoted = await store.insertItem({
            slug: candidate.slug,
            label: candidate.label,
            body: candidate.body,
            sourceUrl: candidate.sourceUrl,
            status: promotionStatus,
            discoveredByModel: candidate.discoveredByModel,
            discoveryRunId: candidate.runId,
          });
        } catch (err) {
          // If item insert fails we still want the candidate row to
          // reflect the judgment (votes are already persisted). Record
          // the judgment with promotedItemId=null and surface the
          // error.
          await store.updateCandidateJudgment(
            candidate.id,
            decision,
            tally.yesCount,
            tally.noCount,
            tally.avgConfidence,
            null,
          );
          return {
            ok: false,
            decision,
            yesCount: tally.yesCount,
            noCount: tally.noCount,
            avgConfidence: tally.avgConfidence,
            promotedItemId: null,
            costUsd,
            error: err instanceof Error ? err.message : String(err),
          };
        }

        // 8. Record the judgment on the candidate row.
        await store.updateCandidateJudgment(
          candidate.id,
          decision,
          tally.yesCount,
          tally.noCount,
          tally.avgConfidence,
          promoted.id,
        );

        log?.info?.(
          {
            candidateId: candidate.id,
            slug: candidate.slug,
            decision,
            yesCount: tally.yesCount,
            noCount: tally.noCount,
            avgConfidence: tally.avgConfidence,
            promotedItemId: promoted.id,
            costUsd,
            requestId: input.requestId,
          },
          "list.judge: decided",
        );

        return {
          ok: true,
          decision,
          yesCount: tally.yesCount,
          noCount: tally.noCount,
          avgConfidence: tally.avgConfidence,
          promotedItemId: promoted.id,
          costUsd,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log?.error?.(
          { candidateId: input.candidateId, slug: input.slug, error: message, requestId: input.requestId },
          "list.judge: unexpected failure",
        );
        return {
          ok: false,
          decision: "escalate",
          yesCount: 0,
          noCount: 0,
          avgConfidence: null,
          promotedItemId: null,
          costUsd: 0,
          error: message,
        };
      }
    },
  };
}

interface Tally {
  yesCount: number;
  noCount: number;
  avgConfidence: number | null;
}

function tallyVotes(votes: VoteOutcome[]): Tally {
  if (votes.length === 0) {
    return { yesCount: 0, noCount: 0, avgConfidence: null };
  }
  let yesCount = 0;
  let noCount = 0;
  let confidenceSum = 0;
  for (const vote of votes) {
    if (vote.verdict === "yes") yesCount += 1;
    else noCount += 1;
    confidenceSum += vote.confidence;
  }
  return {
    yesCount,
    noCount,
    avgConfidence: confidenceSum / votes.length,
  };
}
