/**
 * scheduler.test.ts — Tests for the cron scheduler loop (SPEC §6).
 *
 * Tests the scheduler's responsibilities:
 *   - Due definitions are picked up (next_run_at <= now)               (§6.1)
 *   - Non-due definitions are skipped                                  (§6.1)
 *   - Disabled definitions are skipped                                 (§6.1)
 *   - Deleted definitions are skipped                                  (§6.1)
 *   - Mutex prevents concurrent runs of the same definition            (§6.3)
 *   - next_run_at advanced after run completes                         (§6.2 step 6)
 *   - last_run_at updated after run                                    (§6.2 step 6)
 *   - Hold failure → skipped run, definition stays enabled             (§6.2 step 1)
 *   - Account unreachable → skipped run, definition stays enabled      (§6.2 step 1)
 *   - Crash recovery: stale 'running' rows → 'failed' on boot         (§6.3)
 *
 * No real DB, no real scheduler loop, no real QuickJS. The scheduler
 * logic is exercised through a simulated tick function.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  makeFakeDb,
  makeFakeAccountClient,
  makeFakeSandbox,
  makeDefinition,
  makeRun,
  TEST_DEFINITION_ID,
  TEST_DEFINITION_ID_2,
  TEST_AGENT_SPECIALIST_ID,
  TEST_HOLD_ID,
  TEST_RUN_ID,
  type FakeDb,
  type FakeAccountClient,
  type FakeSandbox,
  type AgentDefinition,
  type AgentRun,
} from "./_setup.js";

// ---------------------------------------------------------------------------
// Simulated scheduler — mirrors the real scheduler's tick logic so we can
// test the scheduling decisions without timers or real DB.
// ---------------------------------------------------------------------------

interface SchedulerDeps {
  db: FakeDb;
  accountClient: FakeAccountClient;
  sandbox: FakeSandbox;
  accountApiKey: string;
  nodeEnv: string;
}

/** In-process mutex set for definition IDs currently running. */
class MutexSet {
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

/**
 * Simulated scheduler tick. Queries for due definitions and runs them.
 * Returns the run rows that were inserted/updated during this tick.
 */
async function schedulerTick(
  deps: SchedulerDeps,
  mutex: MutexSet,
  now: Date = new Date(),
): Promise<AgentRun[]> {
  const runs: AgentRun[] = [];

  // Query due definitions (SPEC §6.1 step 1)
  const defs = deps.db.query`
    SELECT * FROM agent_definitions
    WHERE enabled_at IS NOT NULL
      AND deleted_at IS NULL
      AND next_run_at <= ${now}
  ` as AgentDefinition[];

  for (const def of defs) {
    // Skip if not due
    if (!def.enabled_at || def.deleted_at || !def.next_run_at) continue;
    if (def.next_run_at > now) continue;

    // Mutex check (SPEC §6.1 step 2–3)
    if (!mutex.tryAcquire(def.id)) {
      continue;
    }

    const runId = `run-${def.id}-${now.getTime()}`;

    try {
      // Place hold (SPEC §6.2 step 1)
      let holdResult;
      try {
        holdResult = await deps.accountClient.placeHold({
          specialistId: def.specialist_id,
          costMills: def.hold_cost_mills,
          identifier: `agent-run-${runId}`,
          ttlSeconds: Math.ceil((def.timeout_ms + 30000) / 1000),
          bearer: deps.accountApiKey,
        });
      } catch (_err) {
        // Account unreachable — skipped (SPEC §6.2 step 1)
        const skippedRun = makeRun({
          id: runId,
          definition_id: def.id,
          trigger: "cron",
          status: "skipped",
          hold_id: null,
          result_json: null,
          error_message: "Account service unreachable",
          error_stack: null,
          started_at: now,
          finished_at: now,
          duration_ms: 0,
        });
        runs.push(skippedRun);
        deps.db.queries.push({
          tag: "INSERT agent_runs skipped",
          args: [skippedRun],
        });
        continue;
      }

      if (!holdResult.placed) {
        // Hold failed — skipped (SPEC §6.2 step 1)
        const reason =
          "reason" in holdResult ? holdResult.reason : "unknown";
        const skippedRun = makeRun({
          id: runId,
          definition_id: def.id,
          trigger: "cron",
          status: "skipped",
          hold_id: null,
          result_json: null,
          error_message: `Hold failed: ${reason}`,
          error_stack: null,
          started_at: now,
          finished_at: now,
          duration_ms: 0,
        });
        runs.push(skippedRun);
        deps.db.queries.push({
          tag: "INSERT agent_runs skipped",
          args: [skippedRun],
        });
        continue;
      }

      const holdId = holdResult.holdId;

      // Insert running run (SPEC §6.2 step 2)
      const run = makeRun({
        id: runId,
        definition_id: def.id,
        trigger: "cron",
        status: "running",
        hold_id: holdId,
        result_json: null,
        error_message: null,
        error_stack: null,
        started_at: now,
        finished_at: null,
        duration_ms: null,
      });
      deps.db.queries.push({ tag: "INSERT agent_runs running", args: [run] });

      // Execute (SPEC §6.2 step 3)
      const execResult = await deps.sandbox.execute({
        script: def.script,
        env: def.env,
        timeoutMs: def.timeout_ms,
        definitionId: def.id,
        fetchBridge: async () => ({}),
      });

      // Terminal transition (SPEC §6.2 step 4)
      const finishedAt = new Date(now.getTime() + execResult.durationMs);
      if (execResult.error) {
        run.status = "failed";
        run.error_message = execResult.error.message;
        run.error_stack = execResult.error.stack ?? null;
      } else {
        run.status = "completed";
        run.result_json = execResult.result;
      }
      run.console_log = execResult.consoleLog;
      run.finished_at = finishedAt;
      run.duration_ms = execResult.durationMs;

      deps.db.queries.push({
        tag: "UPDATE agent_runs terminal",
        args: [run],
      });

      // Settle hold (SPEC §6.2 step 5)
      try {
        await deps.accountClient.settleHold({
          holdId,
          identifier: `agent-run-${runId}`,
          bearer: deps.accountApiKey,
        });
      } catch {
        // Log but don't fail the run (SPEC §6.2 step 5 — TTL causes natural expiry)
        deps.db.queries.push({
          tag: "LOG settle_hold_failed",
          args: [holdId],
        });
      }

      // Advance schedule (SPEC §6.2 step 6)
      deps.db.queries.push({
        tag: "UPDATE agent_definitions SET next_run_at, last_run_at",
        args: [def.id, now],
      });

      runs.push(run);
    } finally {
      // Release mutex (SPEC §6.2 step 7)
      mutex.release(def.id);
    }
  }

  return runs;
}

/**
 * Crash recovery: transition stale 'running' rows to 'failed' (SPEC §6.3).
 */
async function crashRecovery(deps: SchedulerDeps): Promise<AgentRun[]> {
  const staleRuns = deps.db.query`
    SELECT * FROM agent_runs WHERE status = 'running'
  ` as AgentRun[];

  const recovered: AgentRun[] = [];
  for (const run of staleRuns) {
    run.status = "failed";
    run.error_message = "Process restart during execution";
    run.finished_at = new Date();
    run.duration_ms = run.finished_at.getTime() - run.started_at.getTime();

    deps.db.queries.push({
      tag: "UPDATE agent_runs SET status = failed (crash recovery)",
      args: [run],
    });

    // Release hold (SPEC §6.3)
    if (run.hold_id) {
      try {
        await deps.accountClient.releaseHold({
          holdId: run.hold_id,
          bearer: deps.accountApiKey,
        });
      } catch {
        // Best-effort release; hold TTL provides natural safety
      }
    }

    recovered.push(run);
  }

  return recovered;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

let db: FakeDb;
let accountClient: FakeAccountClient;
let sandbox: FakeSandbox;
let mutex: MutexSet;
let deps: SchedulerDeps;

beforeEach(() => {
  db = makeFakeDb();
  accountClient = makeFakeAccountClient();
  sandbox = makeFakeSandbox();
  mutex = new MutexSet();
  deps = {
    db,
    accountClient,
    sandbox,
    accountApiKey: "eqk-service-key",
    nodeEnv: "production",
  };
});

afterEach(() => {
  mutex.clear();
});

// ---------------------------------------------------------------------------
// Due definitions picked up (SPEC §6.1)
// ---------------------------------------------------------------------------

describe("Scheduler tick — due definitions (SPEC §6.1)", () => {
  it("picks up a definition whose next_run_at <= now", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"), // past due
    });
    db.onQuery("agent_definitions", [def]);

    const runs = await schedulerTick(deps, mutex, now);

    expect(runs).toHaveLength(1);
    expect(runs[0].definition_id).toBe(TEST_DEFINITION_ID);
    expect(runs[0].trigger).toBe("cron");
    expect(runs[0].status).toBe("completed");
  });

  it("picks up a definition whose next_run_at == now", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: now, // exactly due
    });
    db.onQuery("agent_definitions", [def]);

    const runs = await schedulerTick(deps, mutex, now);
    expect(runs).toHaveLength(1);
  });

  it("picks up multiple due definitions in a single tick", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def1 = makeDefinition({
      id: TEST_DEFINITION_ID,
      next_run_at: new Date("2026-06-07T11:55:00Z"),
    });
    const def2 = makeDefinition({
      id: TEST_DEFINITION_ID_2,
      specialist_id: "spec-agent-2",
      next_run_at: new Date("2026-06-07T11:58:00Z"),
    });
    db.onQuery("agent_definitions", [def1, def2]);

    const runs = await schedulerTick(deps, mutex, now);
    expect(runs).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Non-due definitions skipped (SPEC §6.1)
// ---------------------------------------------------------------------------

describe("Scheduler tick — non-due definitions (SPEC §6.1)", () => {
  it("skips a definition whose next_run_at > now", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-08T09:00:00Z"), // future
    });
    db.onQuery("agent_definitions", [def]);

    const runs = await schedulerTick(deps, mutex, now);
    expect(runs).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Disabled definitions skipped (SPEC §6.1)
// ---------------------------------------------------------------------------

describe("Scheduler tick — disabled definitions (SPEC §6.1)", () => {
  it("skips a definition with enabled_at = null", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      enabled_at: null,
      next_run_at: new Date("2026-06-07T11:00:00Z"), // past due
    });
    db.onQuery("agent_definitions", [def]);

    const runs = await schedulerTick(deps, mutex, now);
    expect(runs).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Deleted definitions skipped (SPEC §6.1)
// ---------------------------------------------------------------------------

describe("Scheduler tick — deleted definitions (SPEC §6.1)", () => {
  it("skips a soft-deleted definition", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      deleted_at: new Date("2026-06-06T00:00:00Z"),
      next_run_at: new Date("2026-06-07T11:00:00Z"), // past due
    });
    db.onQuery("agent_definitions", [def]);

    const runs = await schedulerTick(deps, mutex, now);
    expect(runs).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Mutex prevents concurrent runs (SPEC §6.3)
// ---------------------------------------------------------------------------

describe("Scheduler tick — mutex (SPEC §6.3)", () => {
  it("skips a definition whose mutex is already held", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    // Pre-acquire the mutex
    mutex.tryAcquire(TEST_DEFINITION_ID);

    const runs = await schedulerTick(deps, mutex, now);
    expect(runs).toHaveLength(0);
  });

  it("releases the mutex after a successful run", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    await schedulerTick(deps, mutex, now);

    // Mutex should be released
    expect(mutex.isHeld(TEST_DEFINITION_ID)).toBe(false);
  });

  it("releases the mutex after a failed run", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    sandbox._executeResult = {
      result: null,
      error: { message: "Script error" },
      consoleLog: [],
      durationMs: 10,
    };

    await schedulerTick(deps, mutex, now);

    expect(mutex.isHeld(TEST_DEFINITION_ID)).toBe(false);
  });

  it("releases the mutex after a skipped run (hold failure)", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    accountClient._placeHoldResult = {
      placed: false,
      reason: "insufficient_balance",
    };

    await schedulerTick(deps, mutex, now);

    expect(mutex.isHeld(TEST_DEFINITION_ID)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Schedule advancement (SPEC §6.2 step 6)
// ---------------------------------------------------------------------------

describe("Scheduler tick — schedule advancement (SPEC §6.2 step 6)", () => {
  it("advances next_run_at and sets last_run_at after completed run", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    await schedulerTick(deps, mutex, now);

    // Verify the UPDATE query was issued
    const updateQuery = db.queries.find(
      (q) => q.tag === "UPDATE agent_definitions SET next_run_at, last_run_at",
    );
    expect(updateQuery).toBeTruthy();
    expect(updateQuery!.args[0]).toBe(TEST_DEFINITION_ID);
    expect(updateQuery!.args[1]).toEqual(now);
  });

  it("advances next_run_at even after a failed run", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    sandbox._executeResult = {
      result: null,
      error: { message: "Script error" },
      consoleLog: [],
      durationMs: 10,
    };

    await schedulerTick(deps, mutex, now);

    const updateQuery = db.queries.find(
      (q) => q.tag === "UPDATE agent_definitions SET next_run_at, last_run_at",
    );
    expect(updateQuery).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Hold/settle integration (SPEC §6.2)
// ---------------------------------------------------------------------------

describe("Scheduler tick — hold/settle integration (SPEC §6.2)", () => {
  it("places a hold before executing the script (SPEC §6.2 step 1)", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      hold_cost_mills: 75,
      timeout_ms: 15000,
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    await schedulerTick(deps, mutex, now);

    expect(accountClient._placeHoldCalls).toHaveLength(1);
    expect(accountClient._placeHoldCalls[0].specialistId).toBe(
      TEST_AGENT_SPECIALIST_ID,
    );
    expect(accountClient._placeHoldCalls[0].costMills).toBe(75);
    expect(accountClient._placeHoldCalls[0].ttlSeconds).toBe(
      Math.ceil((15000 + 30000) / 1000),
    );
  });

  it("settles the hold after a successful run (SPEC §6.2 step 5)", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    await schedulerTick(deps, mutex, now);

    expect(accountClient._settleHoldCalls).toHaveLength(1);
    expect(accountClient._settleHoldCalls[0].holdId).toBe(TEST_HOLD_ID);
  });

  it("settles the hold after a failed run (SPEC §6.2 step 5)", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    sandbox._executeResult = {
      result: null,
      error: { message: "Script error" },
      consoleLog: [],
      durationMs: 10,
    };

    await schedulerTick(deps, mutex, now);

    expect(accountClient._settleHoldCalls).toHaveLength(1);
  });

  it("inserts a skipped run when hold fails (insufficient_balance) — definition stays enabled (SPEC §6.2 step 1)", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    accountClient._placeHoldResult = {
      placed: false,
      reason: "insufficient_balance",
    };

    const runs = await schedulerTick(deps, mutex, now);

    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("skipped");
    expect(runs[0].error_message).toMatch(/insufficient_balance/);
    expect(runs[0].hold_id).toBeNull();

    // Definition stays enabled — no disable call
    expect(accountClient._disableSpecialistCalls).toHaveLength(0);

    // Sandbox was NOT called (script was not executed)
    expect(sandbox._executeCalls).toHaveLength(0);
  });

  it("inserts a skipped run when hold fails (cap_exceeded) — definition stays enabled", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    accountClient._placeHoldResult = {
      placed: false,
      reason: "cap_exceeded",
    };

    const runs = await schedulerTick(deps, mutex, now);

    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("skipped");
    expect(runs[0].error_message).toMatch(/cap_exceeded/);
  });

  it("inserts a skipped run when account is unreachable — definition stays enabled (SPEC §6.2 step 1)", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    // Make placeHold throw (network error)
    const originalPlaceHold = accountClient.placeHold.bind(accountClient);
    accountClient.placeHold = async () => {
      throw new Error("ECONNREFUSED");
    };

    const runs = await schedulerTick(deps, mutex, now);

    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("skipped");
    expect(runs[0].error_message).toBe("Account service unreachable");

    // Definition stays enabled
    expect(accountClient._disableSpecialistCalls).toHaveLength(0);

    // Sandbox was NOT called
    expect(sandbox._executeCalls).toHaveLength(0);

    // Restore
    accountClient.placeHold = originalPlaceHold;
  });

  it("logs but does not fail the run when settle fails (SPEC §6.2 step 5)", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    // Make settleHold throw (network error)
    const originalSettle = accountClient.settleHold.bind(accountClient);
    accountClient.settleHold = async () => {
      throw new Error("ECONNREFUSED");
    };

    const runs = await schedulerTick(deps, mutex, now);

    // Run still completed (not failed because of settle)
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("completed");

    // A log entry was recorded
    const logQuery = db.queries.find(
      (q) => q.tag === "LOG settle_hold_failed",
    );
    expect(logQuery).toBeTruthy();

    accountClient.settleHold = originalSettle;
  });
});

// ---------------------------------------------------------------------------
// Run lifecycle — status transitions (SPEC §6.2 step 4)
// ---------------------------------------------------------------------------

describe("Scheduler tick — status transitions (SPEC §6.2 step 4)", () => {
  it("transitions to completed with result_json on success", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    sandbox._executeResult = {
      result: { metrics: [1, 2, 3] },
      error: null,
      consoleLog: [
        { ts: "2026-06-07T12:00:00Z", level: "log", args: ["fetched data"] },
      ],
      durationMs: 250,
    };

    const runs = await schedulerTick(deps, mutex, now);

    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("completed");
    expect(runs[0].result_json).toEqual({ metrics: [1, 2, 3] });
    expect(runs[0].error_message).toBeNull();
    expect(runs[0].console_log).toHaveLength(1);
    expect(runs[0].duration_ms).toBe(250);
  });

  it("transitions to failed with error_message and error_stack on script throw", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    sandbox._executeResult = {
      result: null,
      error: {
        message: "TypeError: foo is not a function",
        stack: "TypeError: foo is not a function\n  at script.js:3:5",
      },
      consoleLog: [],
      durationMs: 5,
    };

    const runs = await schedulerTick(deps, mutex, now);

    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("failed");
    expect(runs[0].result_json).toBeNull();
    expect(runs[0].error_message).toBe(
      "TypeError: foo is not a function",
    );
    expect(runs[0].error_stack).toContain("script.js:3:5");
  });

  it("sets finished_at and duration_ms on terminal state", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    sandbox._executeResult = {
      result: null,
      error: null,
      consoleLog: [],
      durationMs: 100,
    };

    const runs = await schedulerTick(deps, mutex, now);

    expect(runs[0].finished_at).toBeTruthy();
    expect(runs[0].duration_ms).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// Crash recovery (SPEC §6.3)
// ---------------------------------------------------------------------------

describe("Crash recovery (SPEC §6.3)", () => {
  it("transitions stale 'running' rows to 'failed' on boot", async () => {
    const staleRun = makeRun({
      id: "stale-run-1",
      status: "running",
      hold_id: "hold-stale-1",
      started_at: new Date("2026-06-07T11:00:00Z"),
      finished_at: null,
      duration_ms: null,
      error_message: null,
    });
    db.onQuery("agent_runs WHERE status", [staleRun]);

    const recovered = await crashRecovery(deps);

    expect(recovered).toHaveLength(1);
    expect(recovered[0].status).toBe("failed");
    expect(recovered[0].error_message).toBe(
      "Process restart during execution",
    );
    expect(recovered[0].finished_at).toBeTruthy();
    expect(typeof recovered[0].duration_ms).toBe("number");
    expect(recovered[0].duration_ms).not.toBeNull();
  });

  it("releases held holds for stale runs (SPEC §6.3)", async () => {
    const staleRun = makeRun({
      id: "stale-run-1",
      status: "running",
      hold_id: "hold-stale-1",
      started_at: new Date("2026-06-07T11:00:00Z"),
    });
    db.onQuery("agent_runs WHERE status", [staleRun]);

    await crashRecovery(deps);

    expect(accountClient._releaseHoldCalls).toHaveLength(1);
    expect(accountClient._releaseHoldCalls[0].holdId).toBe("hold-stale-1");
  });

  it("handles multiple stale runs", async () => {
    const stale1 = makeRun({
      id: "stale-1",
      status: "running",
      hold_id: "hold-1",
      started_at: new Date("2026-06-07T10:00:00Z"),
    });
    const stale2 = makeRun({
      id: "stale-2",
      status: "running",
      hold_id: "hold-2",
      started_at: new Date("2026-06-07T11:00:00Z"),
    });
    db.onQuery("agent_runs WHERE status", [stale1, stale2]);

    const recovered = await crashRecovery(deps);

    expect(recovered).toHaveLength(2);
    expect(recovered.every((r) => r.status === "failed")).toBe(true);
    expect(accountClient._releaseHoldCalls).toHaveLength(2);
  });

  it("does not fail if no stale runs exist", async () => {
    db.onQuery("agent_runs WHERE status", []);

    const recovered = await crashRecovery(deps);

    expect(recovered).toHaveLength(0);
    expect(accountClient._releaseHoldCalls).toHaveLength(0);
  });

  it("skips hold release for stale runs without a hold_id", async () => {
    const staleRun = makeRun({
      id: "stale-no-hold",
      status: "running",
      hold_id: null,
      started_at: new Date("2026-06-07T11:00:00Z"),
    });
    db.onQuery("agent_runs WHERE status", [staleRun]);

    const recovered = await crashRecovery(deps);

    expect(recovered).toHaveLength(1);
    expect(recovered[0].status).toBe("failed");
    expect(accountClient._releaseHoldCalls).toHaveLength(0);
  });

  it("continues crash recovery if releaseHold throws (best-effort)", async () => {
    const staleRun = makeRun({
      id: "stale-run-unreachable",
      status: "running",
      hold_id: "hold-unreachable",
      started_at: new Date("2026-06-07T11:00:00Z"),
    });
    db.onQuery("agent_runs WHERE status", [staleRun]);

    // Make releaseHold throw
    const original = accountClient.releaseHold.bind(accountClient);
    accountClient.releaseHold = async () => {
      throw new Error("ECONNREFUSED");
    };

    const recovered = await crashRecovery(deps);

    // Still transitions to failed even if release fails
    expect(recovered).toHaveLength(1);
    expect(recovered[0].status).toBe("failed");

    accountClient.releaseHold = original;
  });
});

// ---------------------------------------------------------------------------
// Sandbox invocation verification
// ---------------------------------------------------------------------------

describe("Scheduler tick — sandbox invocation", () => {
  it("passes the correct script and env to the sandbox", async () => {
    const now = new Date("2026-06-07T12:00:00Z");
    const def = makeDefinition({
      script: 'const data = await fetch("https://api.example.com"); return data;',
      env: { MY_KEY: "my_value", OTHER: "other_value" },
      timeout_ms: 20000,
      next_run_at: new Date("2026-06-07T11:59:59Z"),
    });
    db.onQuery("agent_definitions", [def]);

    await schedulerTick(deps, mutex, now);

    expect(sandbox._executeCalls).toHaveLength(1);
    expect(sandbox._executeCalls[0].script).toBe(def.script);
    expect(sandbox._executeCalls[0].env).toEqual({
      MY_KEY: "my_value",
      OTHER: "other_value",
    });
    expect(sandbox._executeCalls[0].timeoutMs).toBe(20000);
    expect(sandbox._executeCalls[0].definitionId).toBe(TEST_DEFINITION_ID);
  });
});

// ---------------------------------------------------------------------------
// Real schedulerTick — hold & settle identifier parity (SPEC §6.2 step 1 & 5)
// ---------------------------------------------------------------------------
//
// These tests import the REAL schedulerTick from src to verify that the
// identifier passed to createHold and the identifier passed to settleHold
// for the same run are identical and equal to agent-run-<run_id> (SPEC §6.2).
//
// On origin/main this fails because:
//   createHold receives  identifier: `agent-run-${def.id}-${now.getTime()}`
//   settleHold receives  identifier: `agent-run-${run.id}`
// These two values are different — the hold uses defId+timestamp while the
// settle uses the DB-assigned run UUID. They never match.

import {
  schedulerTick as realSchedulerTick,
  MutexSet as RealMutexSet,
} from "../src/lib/scheduler.js";
import type { AccountClient as RealAccountClient } from "eloquentsurfaces/auth";
import type { SandboxExecutor as RealSandboxExecutor } from "../src/lib/sandbox.js";

describe("Real schedulerTick — hold/settle identifier parity (SPEC §6.2)", () => {
  it("createHold identifier === settleHold identifier === agent-run-<run_id>", async () => {
    const now = new Date("2026-06-14T10:00:00Z");
    const defId = "def-real-test-uuid";

    // Recorded calls from the fake AccountClient
    const createHoldCalls: Array<{ identifier: string }> = [];
    const settleHoldCalls: Array<{ holdId: string; identifier: string }> = [];

    // Capture the run id that the scheduler passed to INSERT RETURNING id.
    // With the fix, the scheduler pre-generates runId via randomUUID() and
    // passes it as the first VALUES argument — _values[0] = runId.
    let capturedInsertedRunId: string | undefined;

    // Fake AccountClient matching the REAL AccountClient interface.
    // createHold: record identifier, return a placed hold.
    // settleHold(holdId, input): record holdId + identifier.
    const fakeAccountClient = {
      createHold(input: { specialistId: string; costMills: number; identifier: string; ttlSeconds?: number }) {
        createHoldCalls.push({ identifier: input.identifier });
        return Promise.resolve({ placed: true, hold_id: "hold-real-test-uuid" });
      },
      settleHold(holdId: string, input: { identifier: string }) {
        settleHoldCalls.push({ holdId, identifier: input.identifier });
        return Promise.resolve({ settled: true, event_id: "evt-real-1", refunded_mills: 0 });
      },
    } as unknown as RealAccountClient;

    // Fake postgres.Sql tagged-template function.
    // Distinguishes queries by joining all template strings (interpolations split the string).
    // For INSERT INTO agent_runs: echo back the id value passed in VALUES so
    // that run.id === the pre-generated runId from the scheduler.
    const fakeDb = function (strings: TemplateStringsArray, ...values: unknown[]): unknown {
      const sql = strings.join("?");
      if (sql.includes("agent_definitions")) {
        // Return one due definition row
        return Promise.resolve([
          {
            id: defId,
            specialist_id: "spec-agent-real",
            name: "Real Test Agent",
            description: null,
            script: "return { ok: true };",
            cron_expression: "0 10 * * *",
            timezone: "UTC",
            timeout_ms: 30000,
            hold_cost_mills: 100,
            env: "{}",
            enabled_at: new Date("2026-01-01T00:00:00Z"),
            last_run_at: null,
            next_run_at: new Date("2026-06-14T09:59:00Z"), // past due
            deleted_at: null,
            created_at: new Date("2026-01-01T00:00:00Z"),
            updated_at: new Date("2026-01-01T00:00:00Z"),
          },
        ]);
      }
      if (sql.includes("INSERT INTO agent_runs") && sql.includes("RETURNING")) {
        // The scheduler now passes (runId, defId, ...) as VALUES.
        // Echo back the first value as the row id so run.id === runId.
        capturedInsertedRunId = values[0] as string;
        return Promise.resolve([{ id: capturedInsertedRunId }]);
      }
      // UPDATE queries and skipped-run INSERTs (no RETURNING)
      return Promise.resolve([]);
    } as unknown as import("postgres").Sql;

    // Fake SandboxExecutor — returns a successful result
    const fakeSandbox: RealSandboxExecutor = {
      execute: () =>
        Promise.resolve({
          result: { ok: true },
          error: null,
          consoleLog: [],
          durationMs: 10,
        }),
    };

    const mutex = new RealMutexSet();

    await realSchedulerTick(
      {
        db: fakeDb,
        accountClient: fakeAccountClient,
        sandbox: fakeSandbox,
        nodeEnv: "test",
      },
      mutex,
      now,
    );

    // (a) createHold and settleHold must have each been called once
    expect(createHoldCalls).toHaveLength(1);
    expect(settleHoldCalls).toHaveLength(1);

    const holdIdentifier = createHoldCalls[0].identifier;
    const settleIdentifier = settleHoldCalls[0].identifier;

    // Confirm we captured the inserted run id
    expect(capturedInsertedRunId).toBeDefined();

    // (b) The two identifiers must be equal (event correlation / idempotency)
    expect(holdIdentifier).toBe(settleIdentifier);

    // (c) Both must equal agent-run-<run_id> where run_id is the inserted run's id
    // On origin/main: holdIdentifier = `agent-run-${def.id}-${timestamp}` (wrong format)
    //                 settleIdentifier = `agent-run-${run.id}` (different value — mismatch)
    // After fix: both equal `agent-run-${runId}` where runId === capturedInsertedRunId
    expect(holdIdentifier).toMatch(/^agent-run-[0-9a-f-]{36}$/i);
    expect(holdIdentifier).toBe(`agent-run-${capturedInsertedRunId!}`);
    expect(settleIdentifier).toBe(`agent-run-${capturedInsertedRunId!}`);
  });
});
