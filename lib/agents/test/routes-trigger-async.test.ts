/**
 * routes-trigger-async.test.ts — SPEC §6.4 / §7.7 async manual trigger.
 *
 * Drives the REAL app factory (createAgentsApp) through the real bearer
 * auth middleware and the real run route. Proves the trigger:
 *
 *   - enqueues and returns 202 *immediately* while the sandbox is still
 *     in flight (fire-and-forget, not blocked on the script);
 *   - shares one MutexSet with the cron scheduler — a second concurrent
 *     trigger, or a trigger while the cron mutex is held, gets 409;
 *   - releases the shared mutex once the background run settles;
 *   - sets last_run_at on the definition after a manual run terminal;
 *   - returns 200 { run_id, status: "skipped", error } on hold failure,
 *     never executing the sandbox;
 *   - surfaces a unique-violation on the 'running' INSERT as 409 (the
 *     DB-level at-most-once guard, §2.2.2).
 *
 * No real Postgres, no real network, no real QuickJS.
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { createAgentsApp, type AppDeps } from "../src/app.js";
import { MutexSet } from "../src/lib/scheduler.js";
import {
  buildAuthDeps,
  seedCrossTenantKeys,
  seedDefinitionLookup,
  makeGatedSandbox,
  makeSettleBarrier,
  fetchApp,
  bearer,
  OWNER_BEARER,
  TEST_OWNER_ID,
  TEST_AGENT_SPECIALIST_ID,
  TEST_DEFINITION_ID,
  type AuthTestHarness,
  type GatedSandbox,
} from "./_auth-setup.js";

const NOW = new Date("2026-06-07T12:00:00Z");
const NEW_RUN_ID = "run-new-async-1";

function makeDefRow() {
  return {
    id: TEST_DEFINITION_ID,
    specialist_id: TEST_AGENT_SPECIALIST_ID,
    name: "Owned Agent",
    description: null,
    script: "return { ok: true };",
    cron_expression: "0 9 * * *",
    timezone: "UTC",
    timeout_ms: 30000,
    hold_cost_mills: 100,
    env: { SECRET: "hunter2" },
    enabled_at: NOW,
    last_run_at: null,
    next_run_at: new Date("2026-06-08T09:00:00Z"),
    deleted_at: null,
    created_at: NOW,
    updated_at: NOW,
  };
}

/** Wire the common lookups: definition resolves, no running row, fresh run id. */
function seedHappyPath(h: AuthTestHarness): void {
  seedCrossTenantKeys(h.sql);
  seedDefinitionLookup(h.sql, { def: makeDefRow(), ownerId: TEST_OWNER_ID });
  h.sql.onQuery("status = 'running'", []);
  h.sql.onQuery("gen_random_uuid", [{ id: NEW_RUN_ID }]);
}

describe("async manual trigger (SPEC §6.4 / §7.7)", () => {
  // -------------------------------------------------------------------------
  // 202 returns immediately, run still in flight
  // -------------------------------------------------------------------------
  it("returns 202 with run_id immediately while the sandbox is still running", async () => {
    const sandbox = makeGatedSandbox();
    const h = await buildAuthDeps({ sandbox });
    seedHappyPath(h);
    const app = createAgentsApp(h.deps as unknown as AppDeps);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}/trigger`, {
      method: "POST",
      headers: bearer(OWNER_BEARER),
    });

    // 202 must come back even though the gated sandbox has NOT been released.
    expect(res.status).toBe(202);
    const body = (await res.json()) as { run_id: string; status: string };
    expect(body.run_id).toBe(NEW_RUN_ID);
    expect(body.status).toBe("running");

    // The run is genuinely in flight: execute was entered but has not settled,
    // so the terminal UPDATE has not run yet.
    await sandbox.started;
    expect(sandbox.executeCalls).toHaveLength(1);
    const terminalBefore = h.sql.calls.filter(
      (c) => c.text.includes("UPDATE agent_runs SET") && c.text.includes("status ="),
    );
    expect(terminalBefore).toHaveLength(0);

    // Let the background task finish so we don't leak it.
    sandbox.release();
  });

  // -------------------------------------------------------------------------
  // Background task settles: terminal transition + settle + last_run_at + release
  // -------------------------------------------------------------------------
  it("settles the run, sets last_run_at, and releases the mutex after the background task completes", async () => {
    const sandbox = makeGatedSandbox();
    const barrier = makeSettleBarrier();
    const mutex = new MutexSet();
    const h = await buildAuthDeps({
      sandbox,
      mutex,
      onRunSettled: barrier.onRunSettled,
    });
    seedHappyPath(h);
    const app = createAgentsApp(h.deps as unknown as AppDeps);

    await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}/trigger`, {
      method: "POST",
      headers: bearer(OWNER_BEARER),
    });

    // Mutex is held while the run is in flight.
    await sandbox.started;
    expect(mutex.isHeld(TEST_DEFINITION_ID)).toBe(true);

    // Release the sandbox and wait for the background task to settle.
    sandbox.release();
    await barrier.wait();

    // Terminal UPDATE ran.
    const terminal = h.sql.calls.filter(
      (c) => c.text.includes("UPDATE agent_runs SET") && c.text.includes("status ="),
    );
    expect(terminal.length).toBeGreaterThanOrEqual(1);

    // Hold was settled.
    expect(h.accountClient.settleHoldCalls).toHaveLength(1);

    // last_run_at was written on the definition (manual runs update it too).
    const lastRun = h.sql.calls.filter(
      (c) =>
        c.text.includes("UPDATE agent_definitions SET") &&
        c.text.includes("last_run_at ="),
    );
    expect(lastRun.length).toBeGreaterThanOrEqual(1);

    // next_run_at is NOT advanced for a manual run.
    const nextRun = h.sql.calls.filter(
      (c) =>
        c.text.includes("UPDATE agent_definitions SET") &&
        c.text.includes("next_run_at ="),
    );
    expect(nextRun).toHaveLength(0);

    // Mutex released — a subsequent trigger can acquire it.
    expect(mutex.isHeld(TEST_DEFINITION_ID)).toBe(false);
  });

  // -------------------------------------------------------------------------
  // Two concurrent triggers — one 202, one 409 (shared mutex)
  // -------------------------------------------------------------------------
  it("rejects a second concurrent trigger with 409 (shared mutex held)", async () => {
    const sandbox = makeGatedSandbox();
    const h = await buildAuthDeps({ sandbox });
    seedHappyPath(h);
    const app = createAgentsApp(h.deps as unknown as AppDeps);

    // Fire two triggers back to back; the first acquires the mutex and is
    // still in flight (gated), so the second must be rejected.
    const first = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}/trigger`, {
      method: "POST",
      headers: bearer(OWNER_BEARER),
    });
    expect(first.status).toBe(202);
    await sandbox.started;

    const second = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}/trigger`, {
      method: "POST",
      headers: bearer(OWNER_BEARER),
    });
    expect(second.status).toBe(409);

    // Only one run was ever executed.
    expect(sandbox.executeCalls).toHaveLength(1);

    sandbox.release();
  });

  // -------------------------------------------------------------------------
  // Trigger while the cron mutex is held → 409
  // -------------------------------------------------------------------------
  it("returns 409 when the cron scheduler already holds the mutex", async () => {
    const mutex = new MutexSet();
    // Simulate the cron tick holding the lock for this definition.
    expect(mutex.tryAcquire(TEST_DEFINITION_ID)).toBe(true);

    const h = await buildAuthDeps({ mutex });
    seedHappyPath(h);
    const app = createAgentsApp(h.deps as unknown as AppDeps);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}/trigger`, {
      method: "POST",
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(409);

    // The trigger must not have placed a hold or executed the script.
    expect(h.accountClient.createHoldCalls).toHaveLength(0);
    expect(h.sandbox.executeCalls).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Hold failure → 200 skipped shape, sandbox never runs, mutex released
  // -------------------------------------------------------------------------
  it("returns 200 skipped shape when the hold fails, without executing the sandbox", async () => {
    const mutex = new MutexSet();
    const h = await buildAuthDeps({ mutex });
    seedHappyPath(h);
    h.accountClient.createHoldResult = {
      placed: false,
      reason: "insufficient_balance",
    };
    const app = createAgentsApp(h.deps as unknown as AppDeps);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}/trigger`, {
      method: "POST",
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      run_id: string;
      status: string;
      error: string;
    };
    expect(body.status).toBe("skipped");
    expect(body.run_id).toBe(NEW_RUN_ID);
    expect(body.error).toMatch(/insufficient_balance/i);

    // A skipped run row was inserted; the sandbox never ran.
    const skipInsert = h.sql.calls.filter(
      (c) =>
        c.text.includes("INSERT INTO agent_runs") &&
        (c.text.includes("skipped") || c.values.includes("skipped")),
    );
    expect(skipInsert.length).toBeGreaterThanOrEqual(1);
    expect(h.sandbox.executeCalls).toHaveLength(0);

    // Mutex must be released after a skipped run so the next trigger works.
    expect(mutex.isHeld(TEST_DEFINITION_ID)).toBe(false);
  });

  // -------------------------------------------------------------------------
  // Pre-existing running row → 409 before any hold
  // -------------------------------------------------------------------------
  it("returns 409 when a running row already exists, before placing a hold", async () => {
    const h = await buildAuthDeps();
    seedCrossTenantKeys(h.sql);
    seedDefinitionLookup(h.sql, { def: makeDefRow(), ownerId: TEST_OWNER_ID });
    h.sql.onQuery("status = 'running'", [{ id: "already-running" }]);
    const app = createAgentsApp(h.deps as unknown as AppDeps);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}/trigger`, {
      method: "POST",
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(409);
    expect(h.accountClient.createHoldCalls).toHaveLength(0);
    expect(h.sandbox.executeCalls).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Unique-violation on the running INSERT → 409 (DB belt-and-braces, §2.2.2)
  // -------------------------------------------------------------------------
  it("surfaces a unique-violation on the running INSERT as 409", async () => {
    const mutex = new MutexSet();
    const h = await buildAuthDeps({ mutex });
    seedCrossTenantKeys(h.sql);
    seedDefinitionLookup(h.sql, { def: makeDefRow(), ownerId: TEST_OWNER_ID });
    h.sql.onQuery("status = 'running'", []);
    h.sql.onQuery("gen_random_uuid", [{ id: NEW_RUN_ID }]);
    // The 'running' INSERT raises a Postgres unique-violation (code 23505).
    h.sql.onQuery("INSERT INTO agent_runs", () => {
      const err = new Error(
        'duplicate key value violates unique constraint "runs_one_running_per_definition"',
      ) as Error & { code: string };
      err.code = "23505";
      throw err;
    });
    const app = createAgentsApp(h.deps as unknown as AppDeps);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}/trigger`, {
      method: "POST",
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(409);

    // The sandbox never executed, and the mutex was released.
    expect(h.sandbox.executeCalls).toHaveLength(0);
    expect(mutex.isHeld(TEST_DEFINITION_ID)).toBe(false);
  });
});
