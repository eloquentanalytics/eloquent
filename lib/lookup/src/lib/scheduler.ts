import type { Assessor } from "./assess.js";
import type { KeyStore } from "./store.js";

export interface SchedulerOptions {
  store: KeyStore;
  assessor: Assessor;
  intervalMs: number;
  batchSize: number;
  defaultModel: string;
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

/**
 * Background loop. Every `intervalMs` it asks the store for keys whose
 * `next_refresh_at` has passed, looks up their latest prompt, and runs
 * the assessor. Successful assess inserts an assessment, which the
 * store bumps `next_refresh_at` from. Keys with no prompt history have
 * their refresh pushed out by the same interval so they don't starve
 * the rest of the queue.
 */
export function startScheduler(opts: SchedulerOptions): SchedulerHandle {
  const { store, assessor, intervalMs, batchSize, defaultModel, log } = opts;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function tick(nowOverride?: Date): Promise<number> {
    let processed = 0;
    try {
      const now = nowOverride ?? new Date();
      const due = await store.findDueKeys(now, batchSize);
      for (const row of due) {
        if (!row.latestPrompt) {
          await store.bumpNextRefreshSkipped(row.key, now);
          log?.warn({ key: row.key }, "scheduler_skip_no_prompt");
          continue;
        }
        const outcome = await assessor.assess({
          key: row.key,
          prompt: row.latestPrompt,
          model: defaultModel,
        });
        processed += 1;
        if (!outcome.ok) {
          log?.warn({ key: row.key, err: outcome.error }, "scheduler_assess_failed");
        }
      }
    } catch (err) {
      log?.error({ err: err instanceof Error ? err.message : String(err) }, "scheduler_tick_error");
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
