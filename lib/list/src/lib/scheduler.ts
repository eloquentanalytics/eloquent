// Background scheduler driver — SPEC §6.2.
//
// Every `intervalMs` we ask the store for lists whose `next_refresh_at`
// has passed (capped at `batchSize`), and run the discover → dedup →
// judge pipeline for each. The shape mirrors lookup's scheduler:
// `setTimeout` re-arm, `tick()` exposed for tests, `stop()` to clear
// the timer. Errors inside a single list's run never crash the tick —
// the orchestrator (`run.ts`) is already documented to never throw, so
// the try/catch here is belt-and-suspenders against an unexpected
// bug surfacing in the loop iterator.
//
// On each due list we pass:
//   - trigger: "scheduled" — the runner uses this to bump next_refresh_at.
//   - includeRemovalSweep: true iff the list has a removalIntervalHours
//     set. SPEC §6.2 step 2 says the scheduler also runs the removal
//     sweep when the last removal sweep is older than the interval; v1
//     does not track "last removal sweep at" so we simplify by running
//     the sweep on every scheduled refresh of a list with a removal
//     cadence. The removal sweep is itself batch-capped
//     (LIST_REMOVAL_BATCH_SIZE) so per-tick cost is bounded.
//   - maxCandidates: 20 — the SPEC default for refresh runs (§2.4).

import type { Runner } from "./run.js";
import type { ListStore } from "./store.js";

export interface SchedulerOptions {
  store: ListStore;
  runner: Runner;
  /** LIST_SCHEDULER_INTERVAL_MS — default 60000. */
  intervalMs: number;
  /** LIST_SCHEDULER_BATCH_SIZE — default 5. */
  batchSize: number;
  log?: {
    info: (o: object, msg: string) => void;
    warn: (o: object, msg: string) => void;
    error: (o: object, msg: string) => void;
  };
}

export interface SchedulerHandle {
  stop(): Promise<void>;
  /** Run a single tick manually — useful for tests. */
  tick(now?: Date): Promise<number>;
}

const SCHEDULED_MAX_CANDIDATES = 20;

export function startScheduler(opts: SchedulerOptions): SchedulerHandle {
  const { store, runner, intervalMs, batchSize, log } = opts;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function tick(nowOverride?: Date): Promise<number> {
    let processed = 0;
    try {
      const now = nowOverride ?? new Date();
      const due = await store.findDueLists(now, batchSize);
      for (const list of due) {
        try {
          const includeRemovalSweep = list.removalIntervalHours != null;
          const result = await runner.run({
            slug: list.slug,
            trigger: "scheduled",
            includeRemovalSweep,
            maxCandidates: SCHEDULED_MAX_CANDIDATES,
          });
          processed += 1;
          if (result.error) {
            log?.warn(
              {
                slug: list.slug,
                run_id: result.runId,
                err: result.error,
              },
              "scheduler_run_failed",
            );
          } else {
            log?.info(
              {
                slug: list.slug,
                run_id: result.runId,
                discovered: result.discovered,
                deduped: result.deduped,
                judged_accepted: result.judgedAccepted,
                judged_pending: result.judgedPending,
                judged_rejected: result.judgedRejected,
                removed: result.removed,
                cost_usd: result.costUsd,
              },
              "scheduler_run_ok",
            );
          }
        } catch (err) {
          // runner.run is documented to never throw — defend against
          // future regressions so one bad list doesn't kill the whole
          // tick.
          log?.error(
            {
              slug: list.slug,
              err: err instanceof Error ? err.message : String(err),
            },
            "scheduler_run_threw",
          );
        }
      }
    } catch (err) {
      log?.error(
        { err: err instanceof Error ? err.message : String(err) },
        "scheduler_tick_error",
      );
    }
    return processed;
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(async () => {
      await tick();
      schedule();
    }, intervalMs);
  }

  schedule();
  log?.info({ interval_ms: intervalMs, batch_size: batchSize }, "scheduler_started");

  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      log?.info({}, "scheduler_stopped");
    },
    tick,
  };
}
