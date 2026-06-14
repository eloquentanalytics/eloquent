// Refresh-run orchestrator — SPEC §4 (the full discover → dedup → judge
// → record loop) and §6 (refresh cadence + cost ceiling).
//
// A "run" is the unit of work behind both the "Check again" button
// (POST /api/list/:slug/refresh) and the scheduler tick. This module
// composes the four pipeline pieces into a single linear sequence and
// records the aggregate outcome on the `runs` row.
//
// Shape:
//   1. Insert a runs row (trigger=manual|scheduled). Capture runId.
//   2. discover → N candidate rows.
//   3. For each candidate (pair-call budget tracked by dedupMaxPairs):
//        dedupe. Duplicates short-circuit — they are NOT judged.
//   4. For each non-duplicate (capped by judgeMaxCandidates):
//        judge. Tally accepted / escalated / rejected.
//   5. If includeRemovalSweep, run the removal sweep.
//   6. completeRun(runId, totals). bumpNextRefresh — store no-ops when
//      the list has no refresh_interval_hours set.
//   7. Return the totals as a RunResult.
//
// Cost ceiling (SPEC §6.3): before each costly phase (dedup, judge,
// removal sweep) we check whether the running cost has crossed
// maxRunCostUsd. If it has, we stop dispatching new work in that phase
// and log the cap-hit. The remaining candidates simply stop being
// processed in *this* run; their candidate rows still exist and would
// be picked up by a future tick if we wire that path later. v1's
// per-phase costUsd is always 0 (no price table yet) so the ceiling
// is effectively dormant — but the check is in place so the moment a
// real cost table lands, the ceiling kicks in without further wiring.
//
// Never throws. Any unhandled error captures a string into RunResult.error
// and still calls completeRun so the runs row is finalized rather than
// orphaned in started-but-never-completed state. The caller (route
// handler or scheduler) just inspects RunResult.

import type { createDeduper } from "./dedup.js";
import type { createDiscoverer } from "./discover.js";
import type { createJudger } from "./judge.js";
import type { createRemovalSweeper } from "./remove.js";
import type { ListStore } from "./store.js";

export interface RunInput {
  slug: string;
  trigger: "manual" | "scheduled";
  includeRemovalSweep: boolean;
  maxCandidates: number;
  requestId?: string;
  /**
   * Pre-created run id (SPEC §2.4, async refresh). When the caller has
   * already inserted the `runs` row — so it can return a pollable
   * `run_id` synchronously — it passes that id here and the runner
   * adopts it instead of inserting its own. Omit (the scheduler path
   * and sync refresh) and the runner inserts the row itself.
   */
  runId?: string;
}

export interface RunLogger {
  debug?(obj: unknown, msg?: string): void;
  info?(obj: unknown, msg?: string): void;
  warn?(obj: unknown, msg?: string): void;
  error?(obj: unknown, msg?: string): void;
}

export interface RunDeps {
  store: ListStore;
  discoverer: ReturnType<typeof createDiscoverer>;
  deduper: ReturnType<typeof createDeduper>;
  judger: ReturnType<typeof createJudger>;
  remover: ReturnType<typeof createRemovalSweeper>;
  /** LIST_MAX_RUN_COST_USD — SPEC §6.3, default `5.00`. */
  maxRunCostUsd: number;
  /**
   * LIST_DEDUP_MAX_PAIRS — per-run budget on total dedup LLM pair calls
   * (SPEC §6.3). The orchestrator passes this as a decreasing `maxPairs`
   * ceiling to each `deduper.dedupe()` call and stops dispatching new
   * candidates once the budget is exhausted.
   */
  dedupMaxPairs: number;
  /** LIST_JUDGE_MAX_CANDIDATES — per-run cap on candidates that proceed to judging. */
  judgeMaxCandidates: number;
  /** LIST_REMOVAL_BATCH_SIZE — items checked per removal sweep. */
  removalBatchSize: number;
  log?: RunLogger;
}

export interface RunResult {
  runId: string;
  discovered: number;
  deduped: number;
  judgedAccepted: number;
  judgedPending: number;
  judgedRejected: number;
  removed: number;
  costUsd: number;
  startedAt: Date;
  completedAt: Date;
  error: string | null;
}

export interface Runner {
  run(input: RunInput): Promise<RunResult>;
}

export function createRunner(deps: RunDeps): Runner {
  const {
    store,
    discoverer,
    deduper,
    judger,
    remover,
    maxRunCostUsd,
    dedupMaxPairs,
    judgeMaxCandidates,
    removalBatchSize,
    log,
  } = deps;

  return {
    async run(input: RunInput): Promise<RunResult> {
      const startedAt = new Date();
      // 1. Open the runs row up-front so failures still have somewhere
      //    to land. The async-refresh route (SPEC §2.4) inserts the row
      //    itself so it can hand the caller a pollable run_id
      //    synchronously, then passes that id in via input.runId — we
      //    adopt it and skip the insert. Otherwise (scheduler + sync
      //    refresh) we insert here. If insertRun itself fails there is
      //    no recovery — return a synthetic result with the error.
      let runId: string;
      if (input.runId) {
        runId = input.runId;
      } else {
        try {
          const row = await store.insertRun({
            slug: input.slug,
            trigger: input.trigger,
          });
          runId = row.id;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          log?.error?.(
            { slug: input.slug, err: msg, requestId: input.requestId },
            "list.run: insertRun failed",
          );
          return {
            runId: "",
            discovered: 0,
            deduped: 0,
            judgedAccepted: 0,
            judgedPending: 0,
            judgedRejected: 0,
            removed: 0,
            costUsd: 0,
            startedAt,
            completedAt: new Date(),
            error: msg,
          };
        }
      }

      let discovered = 0;
      let deduped = 0;
      let judgedAccepted = 0;
      let judgedPending = 0;
      let judgedRejected = 0;
      let removed = 0;
      let costUsd = 0;
      let terminalError: string | null = null;

      // Surviving candidate ids carried between phases.
      const nonDuplicateCandidateIds: string[] = [];

      try {
        // 2. Discover.
        const discoverOutcome = await discoverer.discover({
          slug: input.slug,
          runId,
          maxCandidates: input.maxCandidates,
          requestId: input.requestId,
        });
        costUsd += discoverOutcome.costUsd;
        discovered = discoverOutcome.candidates.length;
        if (!discoverOutcome.ok) {
          // Discovery failure is not fatal to the run — we still finalize
          // with whatever we have (zero candidates). Record the reason
          // and move on; downstream phases will see an empty list.
          terminalError = discoverOutcome.error ?? "discovery failed";
          log?.warn?.(
            { slug: input.slug, runId, error: terminalError, requestId: input.requestId },
            "list.run: discovery phase failed",
          );
        }

        // 3. Dedup. SPEC §6.3: LIST_DEDUP_MAX_PAIRS is a per-run budget on
        //    the total number of LLM pair calls issued across ALL candidates.
        //    We iterate every discovered candidate but pass the remaining
        //    budget into each dedupe() call as `maxPairs`. When the budget
        //    hits zero we stop dispatching and leave the remaining candidates
        //    undeduped for this run (their rows persist for the next tick).
        let remainingPairBudget = Math.max(0, dedupMaxPairs);

        for (const cand of discoverOutcome.candidates) {
          if (costUsd >= maxRunCostUsd) {
            log?.warn?.(
              {
                slug: input.slug,
                runId,
                costUsd,
                maxRunCostUsd,
                phase: "dedup",
                requestId: input.requestId,
              },
              "list.run: cost ceiling hit before dedup — skipping remaining candidates",
            );
            break;
          }

          if (remainingPairBudget <= 0) {
            log?.warn?.(
              {
                slug: input.slug,
                runId,
                dedupMaxPairs,
                phase: "dedup",
                requestId: input.requestId,
              },
              "list.run: dedup pair-call budget exhausted — skipping remaining candidates",
            );
            break;
          }

          const outcome = await deduper.dedupe({
            slug: input.slug,
            candidateId: cand.candidateId,
            maxPairs: remainingPairBudget,
            requestId: input.requestId,
          });
          costUsd += outcome.costUsd;
          remainingPairBudget -= outcome.pairCallsMade;

          if (!outcome.ok) {
            log?.warn?.(
              {
                slug: input.slug,
                runId,
                candidateId: cand.candidateId,
                error: outcome.error,
                requestId: input.requestId,
              },
              "list.run: dedup outcome not ok — treating as non-duplicate for downstream judgment",
            );
          }

          if (outcome.decision === "duplicate") {
            // Duplicates short-circuit: SPEC §4.2 step 4. They are NOT
            // judged. They DO count as "deduped" (survivors of the
            // dedup phase that resolved cleanly).
            deduped += 1;
            continue;
          }

          // unique OR ambiguous → proceeds to judging. Per the SPEC §4.3,
          // ambiguous still goes to the panel; the candidate row carries
          // the ambiguous flag for the review queue.
          deduped += 1;
          nonDuplicateCandidateIds.push(cand.candidateId);
        }

        // 4. Judge. Cap by judgeMaxCandidates.
        const judgeSet = nonDuplicateCandidateIds.slice(
          0,
          Math.max(0, judgeMaxCandidates),
        );

        for (const candidateId of judgeSet) {
          if (costUsd >= maxRunCostUsd) {
            log?.warn?.(
              {
                slug: input.slug,
                runId,
                costUsd,
                maxRunCostUsd,
                phase: "judge",
                requestId: input.requestId,
              },
              "list.run: cost ceiling hit before judge — skipping remaining candidates",
            );
            break;
          }

          const outcome = await judger.judge({
            slug: input.slug,
            candidateId,
            requestId: input.requestId,
          });
          costUsd += outcome.costUsd;

          if (!outcome.ok) {
            log?.warn?.(
              {
                slug: input.slug,
                runId,
                candidateId,
                error: outcome.error,
                requestId: input.requestId,
              },
              "list.run: judge outcome not ok — counting decision anyway",
            );
          }

          // Count by decision regardless of ok-ness: judge always
          // returns a decision (even on failure it picks "escalate"
          // safe-default), and the candidate has been recorded against
          // the run already.
          if (outcome.decision === "accept") judgedAccepted += 1;
          else if (outcome.decision === "escalate") judgedPending += 1;
          else if (outcome.decision === "reject") judgedRejected += 1;
        }

        // 5. Removal sweep (optional).
        if (input.includeRemovalSweep) {
          if (costUsd >= maxRunCostUsd) {
            log?.warn?.(
              {
                slug: input.slug,
                runId,
                costUsd,
                maxRunCostUsd,
                phase: "removal_sweep",
                requestId: input.requestId,
              },
              "list.run: cost ceiling hit before removal sweep — skipping",
            );
          } else {
            const outcome = await remover.sweep({
              slug: input.slug,
              batchSize: removalBatchSize,
              requestId: input.requestId,
            });
            costUsd += outcome.costUsd;
            removed = outcome.removed;
            if (!outcome.ok) {
              log?.warn?.(
                {
                  slug: input.slug,
                  runId,
                  error: outcome.error,
                  requestId: input.requestId,
                },
                "list.run: removal sweep failed",
              );
              // Don't overwrite a discovery terminal error with a sweep
              // one — discovery is more load-bearing. Only record if no
              // earlier error exists.
              if (terminalError === null) {
                terminalError = outcome.error ?? "removal sweep failed";
              }
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        terminalError = msg;
        log?.error?.(
          { slug: input.slug, runId, err: msg, requestId: input.requestId },
          "list.run: unhandled error",
        );
      }

      // 6. Finalize the run row. completeRun handles last_refreshed_at
      //    and total_cost_usd bookkeeping on the parent list.
      try {
        await store.completeRun(runId, {
          discovered,
          deduped,
          judgedAccepted,
          judgedPending,
          judgedRejected,
          removed,
          costUsd,
          error: terminalError,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log?.error?.(
          { slug: input.slug, runId, err: msg, requestId: input.requestId },
          "list.run: completeRun failed",
        );
        if (terminalError === null) terminalError = msg;
      }

      // 7. Push next_refresh_at forward. The store no-ops when the list
      //    has no refresh_interval_hours set (manual-only lists). We
      //    only do this on scheduled triggers — manual refreshes don't
      //    reset the cadence clock since the spec's wording in §6.2 is
      //    explicit that next_refresh_at advances per scheduler success.
      if (input.trigger === "scheduled") {
        try {
          await store.bumpNextRefresh(input.slug, new Date());
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          log?.warn?.(
            { slug: input.slug, runId, err: msg, requestId: input.requestId },
            "list.run: bumpNextRefresh failed",
          );
        }
      }

      const completedAt = new Date();
      log?.info?.(
        {
          slug: input.slug,
          runId,
          trigger: input.trigger,
          discovered,
          deduped,
          judgedAccepted,
          judgedPending,
          judgedRejected,
          removed,
          costUsd,
          error: terminalError,
          requestId: input.requestId,
        },
        "list.run: completed",
      );

      return {
        runId,
        discovered,
        deduped,
        judgedAccepted,
        judgedPending,
        judgedRejected,
        removed,
        costUsd,
        startedAt,
        completedAt,
        error: terminalError,
      };
    },
  };
}
