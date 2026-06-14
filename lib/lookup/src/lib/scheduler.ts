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

// Maximum number of assess attempts per key per tick (SPEC §5.1 step 5 —
// "On failure (3 retries), log and skip until next cycle.").
const MAX_ASSESS_ATTEMPTS = 3;

/**
 * Background loop. Every `intervalMs` it asks the store for keys whose
 * `next_refresh_at` has passed, looks up their latest prompt, and runs
 * the assessor. Successful assess inserts an assessment, which the
 * store bumps `next_refresh_at` from. Keys with no prompt history have
 * their refresh pushed out by the same interval so they don't starve
 * the rest of the queue. On persistent failure (all MAX_ASSESS_ATTEMPTS
 * exhausted), `next_refresh_at` is advanced so the key doesn't re-consume
 * the batch head on every tick.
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
        // Build a refresh prompt by appending a freshness suffix to the stored
        // prompt (SPEC §3.3.1 / §5.1 step 3). The suffix includes the tick's
        // `now` ISO timestamp so the composite hash differs each cycle, causing
        // recordPrompt + insertAssessment to write a new, time-aware entry.
        // The stored prompt in the prompts table is never mutated.
        const freshnessSuffix = `\n\nLast checked ${now.toISOString()}.`;
        const refreshPrompt = `${row.latestPrompt}${freshnessSuffix}`;

        // Retry up to MAX_ASSESS_ATTEMPTS times, breaking on first success
        // (SPEC §5.1 step 5 — "On failure (3 retries), log and skip until next cycle.").
        let outcome: Awaited<ReturnType<typeof assessor.assess>> = { ok: false, error: "not attempted" };
        for (let attempt = 1; attempt <= MAX_ASSESS_ATTEMPTS; attempt++) {
          outcome = await assessor.assess({
            key: row.key,
            prompt: refreshPrompt,
            model: defaultModel,
          });
          if (outcome.ok) break;
          log?.warn({ key: row.key, attempt, err: outcome.error }, "scheduler_assess_failed");
        }
        processed += 1;
        if (!outcome.ok) {
          // Persistent failure: advance next_refresh_at so this key doesn't
          // re-consume the batch head every tick (SPEC §5.1 step 5 — log and
          // skip until next cycle).
          await store.bumpNextRefreshSkipped(row.key, now);
          log?.warn({ key: row.key, attempts: MAX_ASSESS_ATTEMPTS }, "scheduler_assess_skipped");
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
