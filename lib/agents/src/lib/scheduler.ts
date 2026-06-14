/**
 * Cron scheduler loop (SPEC §6).
 *
 * Runs every SCHEDULER_TICK_MS. On each tick:
 * 1. Queries agent_definitions for due rows.
 * 2. Acquires in-process mutex per definition.
 * 3. Executes the run lifecycle (hold, execute, settle, advance).
 * 4. Releases mutex.
 *
 * Also provides crash recovery (SPEC §6.3).
 */

import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import {
  type AccountClient,
  AccountClientError,
} from "eloquentsurfaces/auth";
import type { SandboxExecutor } from "./sandbox.js";
import { createFetchBridge } from "./fetch-bridge.js";
import { SCHEDULER_TICK_MS } from "../config.js";

// ---------------------------------------------------------------------------
// Mutex set
// ---------------------------------------------------------------------------

export class MutexSet {
  private held = new Set<string>();

  tryAcquire(defId: string): boolean {
    if (this.held.has(defId)) return false;
    this.held.add(defId);
    return true;
  }

  release(defId: string): void {
    this.held.delete(defId);
  }

  isHeld(defId: string): boolean {
    return this.held.has(defId);
  }

  clear(): void {
    this.held.clear();
  }
}

// ---------------------------------------------------------------------------
// Scheduler deps
// ---------------------------------------------------------------------------

export interface SchedulerDeps {
  db: postgres.Sql;
  accountClient: AccountClient;
  sandbox: SandboxExecutor;
  nodeEnv: string;
}

// ---------------------------------------------------------------------------
// Scheduler tick
// ---------------------------------------------------------------------------

/**
 * Run a single scheduler tick. Queries for due definitions and runs them.
 */
export async function schedulerTick(
  deps: SchedulerDeps,
  mutex: MutexSet,
  now: Date = new Date(),
): Promise<void> {
  // Query due definitions (SPEC §6.1 step 1)
  const defs = await deps.db`
    SELECT * FROM agent_definitions
    WHERE enabled_at IS NOT NULL
      AND deleted_at IS NULL
      AND next_run_at <= ${now}
  `;

  for (const def of defs) {
    // Skip if not due
    if (!def.enabled_at || def.deleted_at || !def.next_run_at) continue;
    if (new Date(def.next_run_at) > now) continue;

    // Mutex check (SPEC §6.1 step 2-3)
    if (!mutex.tryAcquire(def.id)) {
      continue;
    }

    // Pre-generate run id so hold and settle identifiers both equal agent-run-<runId> (SPEC §6.2 step 1 & step 5)
    const runId = randomUUID();

    try {
      // Place hold via shared AccountClient (SPEC §6.2 step 1)
      let holdId: string;
      try {
        const holdResult = await deps.accountClient.createHold({
          specialistId: def.specialist_id,
          costMills: Number(def.hold_cost_mills),
          identifier: `agent-run-${runId}`,
          ttlSeconds: Math.ceil((Number(def.timeout_ms) + 30_000) / 1000),
        });

        // Account returns { placed, hold_id } or throws AccountClientError
        const placed = (holdResult as { placed?: boolean }).placed;
        const newHoldId = (holdResult as { hold_id?: string }).hold_id;

        if (placed === false || !newHoldId) {
          // Hold failed -- skipped (SPEC §6.2 step 1)
          const reason = (holdResult as { reason?: string }).reason ?? "unknown";
          await deps.db`
            INSERT INTO agent_runs (definition_id, trigger, status, error_message, started_at, finished_at, duration_ms)
            VALUES (${def.id}, 'cron', 'skipped', ${`Hold failed: ${reason}`}, ${now}, ${now}, 0)
          `;
          continue;
        }
        holdId = newHoldId;
      } catch (err) {
        if (err instanceof AccountClientError) {
          // Account unreachable -- skipped (SPEC §6.2 step 1)
          await deps.db`
            INSERT INTO agent_runs (definition_id, trigger, status, error_message, started_at, finished_at, duration_ms)
            VALUES (${def.id}, 'cron', 'skipped', 'Account service unreachable', ${now}, ${now}, 0)
          `;
          continue;
        }
        throw err;
      }

      // Insert running run (SPEC §6.2 step 2) — explicit id so run.id === runId
      const [run] = await deps.db`
        INSERT INTO agent_runs (id, definition_id, trigger, status, hold_id, started_at)
        VALUES (${runId}, ${def.id}, 'cron', 'running', ${holdId}, ${now})
        RETURNING id
      `;

      // Execute (SPEC §6.2 step 3)
      const fetchBridge = createFetchBridge({
        definitionId: def.id,
        timeoutMs: Number(def.timeout_ms),
        nodeEnv: deps.nodeEnv,
      });

      const execResult = await deps.sandbox.execute({
        script: def.script,
        env: typeof def.env === "string" ? JSON.parse(def.env) : def.env,
        timeoutMs: Number(def.timeout_ms),
        definitionId: def.id,
        fetchBridge,
      });

      // Terminal transition (SPEC §6.2 step 4)
      const finishedAt = new Date(now.getTime() + execResult.durationMs);
      if (execResult.error) {
        await deps.db`
          UPDATE agent_runs SET
            status = 'failed',
            error_message = ${execResult.error.message},
            error_stack = ${execResult.error.stack ?? null},
            console_log = ${JSON.stringify(execResult.consoleLog)},
            finished_at = ${finishedAt},
            duration_ms = ${execResult.durationMs}
          WHERE id = ${run.id}
        `;
      } else {
        await deps.db`
          UPDATE agent_runs SET
            status = 'completed',
            result_json = ${JSON.stringify(execResult.result)},
            console_log = ${JSON.stringify(execResult.consoleLog)},
            finished_at = ${finishedAt},
            duration_ms = ${execResult.durationMs}
          WHERE id = ${run.id}
        `;
      }

      // Settle hold via shared AccountClient (SPEC §6.2 step 5)
      try {
        await deps.accountClient.settleHold(holdId, {
          identifier: `agent-run-${runId}`,
        });
      } catch (err) {
        // Log but don't fail the run (SPEC §6.2 step 5 -- TTL causes natural expiry)
        if (err instanceof AccountClientError) {
          console.error(JSON.stringify({
            level: "error", service: "agents",
            message: `Failed to settle hold ${holdId} for run ${run.id}`,
            status: err.status,
          }));
        }
      }

      // Advance schedule (SPEC §6.2 step 6)
      try {
        const { computeNextRun } = await import("./cron.js");
        const nextRunAt = computeNextRun(def.cron_expression, def.timezone, now);
        await deps.db`
          UPDATE agent_definitions SET
            next_run_at = ${nextRunAt},
            last_run_at = ${now},
            updated_at = ${now}
          WHERE id = ${def.id}
        `;
      } catch {
        // If cron computation fails, just advance by setting last_run_at
        await deps.db`
          UPDATE agent_definitions SET
            last_run_at = ${now},
            updated_at = ${now}
          WHERE id = ${def.id}
        `;
      }
    } finally {
      // Release mutex (SPEC §6.2 step 7)
      mutex.release(def.id);
    }
  }
}

// ---------------------------------------------------------------------------
// Crash recovery (SPEC §6.3)
// ---------------------------------------------------------------------------

/**
 * On process boot, transition stale 'running' rows to 'failed'
 * and release their holds.
 */
export async function crashRecovery(deps: SchedulerDeps): Promise<void> {
  const staleRuns = await deps.db`
    SELECT * FROM agent_runs WHERE status = 'running'
  `;

  for (const run of staleRuns) {
    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - new Date(run.started_at).getTime();

    await deps.db`
      UPDATE agent_runs SET
        status = 'failed',
        error_message = 'Process restart during execution',
        finished_at = ${finishedAt},
        duration_ms = ${durationMs}
      WHERE id = ${run.id}
    `;

    // Release hold via shared AccountClient (SPEC §6.3)
    if (run.hold_id) {
      try {
        await deps.accountClient.releaseHold(run.hold_id);
      } catch {
        // Best-effort release; hold TTL provides natural safety
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Scheduler start
// ---------------------------------------------------------------------------

/**
 * Start the scheduler loop. Returns a cleanup function.
 *
 * The caller may pass a shared `MutexSet` so the manual trigger route
 * (SPEC §6.4) and the cron loop coordinate on the same per-definition
 * locks. When omitted, a private mutex is created (back-compat).
 */
export function startScheduler(
  deps: SchedulerDeps,
  mutex: MutexSet = new MutexSet(),
): () => void {

  // Run crash recovery on boot
  crashRecovery(deps).catch((err) => {
    console.error("Crash recovery failed:", err);
  });

  const interval = setInterval(() => {
    schedulerTick(deps, mutex).catch((err) => {
      console.error("Scheduler tick failed:", err);
    });
  }, SCHEDULER_TICK_MS);

  return () => {
    clearInterval(interval);
    mutex.clear();
  };
}
