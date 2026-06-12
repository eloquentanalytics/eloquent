/**
 * Run routes (SPEC §7.7-§7.9).
 *
 * POST /api/agents/:id/trigger       — manual trigger   (§7.7)
 * GET  /api/agents/:id/runs          — run history      (§7.8)
 * GET  /api/agents/:id/runs/:runId   — run detail       (§7.9)
 */

import { Hono } from "hono";
import type postgres from "postgres";
import {
  getAuth,
  type AccountClient,
  AccountClientError,
} from "eloquentsurfaces/auth";
import type { SandboxExecutor } from "../lib/sandbox.js";
import { MutexSet } from "../lib/scheduler.js";
import { createFetchBridge } from "../lib/fetch-bridge.js";

export interface RunRouteDeps {
  db: postgres.Sql;
  accountClient: AccountClient;
  sandbox: SandboxExecutor;
  /** Shared at-most-once mutex (SPEC §6.3 / §6.4). Defaults to a private set. */
  mutex?: MutexSet;
  nodeEnv: string;
  /**
   * Test seam (SPEC §6.4): called after the fire-and-forget background run
   * finishes its terminal transition, settle, and mutex release. Undefined
   * in production.
   */
  onRunSettled?: () => void;
}

/** Postgres unique-violation. */
const PG_UNIQUE_VIOLATION = "23505";

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === PG_UNIQUE_VIOLATION
  );
}

/**
 * The fire-and-forget background task for a manual run (SPEC §6.4 step 8).
 * Executes the script, writes the terminal transition (§6.2 step 4),
 * settles the hold (§6.2 step 5), sets `last_run_at` (but NOT
 * `next_run_at`), then releases the shared mutex (§6.2 step 7). Never
 * throws into the void caller; all failures are contained.
 */
async function runInBackground(args: {
  db: postgres.Sql;
  accountClient: AccountClient;
  sandbox: SandboxExecutor;
  nodeEnv: string;
  mutex: MutexSet;
  def: { id: string; script: string; env: unknown; timeout_ms: number | string };
  runId: string;
  holdId: string;
  onRunSettled?: () => void;
}): Promise<void> {
  const { db, accountClient, sandbox, nodeEnv, mutex, def, runId, holdId } =
    args;
  const defId = def.id;
  try {
    const fetchBridge = createFetchBridge({
      definitionId: defId,
      timeoutMs: Number(def.timeout_ms),
      nodeEnv,
    });

    const env = typeof def.env === "string" ? JSON.parse(def.env) : def.env;

    const execResult = await sandbox.execute({
      script: def.script,
      env,
      timeoutMs: Number(def.timeout_ms),
      definitionId: defId,
      fetchBridge,
    });

    // Terminal transition (SPEC §6.2 step 4).
    if (execResult.error) {
      await db`
        UPDATE agent_runs SET
          status = 'failed',
          error_message = ${execResult.error.message},
          error_stack = ${execResult.error.stack ?? null},
          console_log = ${JSON.stringify(execResult.consoleLog)},
          finished_at = now(),
          duration_ms = ${execResult.durationMs}
        WHERE id = ${runId}
      `;
    } else {
      await db`
        UPDATE agent_runs SET
          status = 'completed',
          result_json = ${JSON.stringify(execResult.result)},
          console_log = ${JSON.stringify(execResult.consoleLog)},
          finished_at = now(),
          duration_ms = ${execResult.durationMs}
        WHERE id = ${runId}
      `;
    }

    // Settle hold via shared AccountClient (SPEC §6.2 step 5).
    try {
      await accountClient.settleHold(holdId, {
        identifier: `agent-run-${runId}`,
      });
    } catch (err) {
      if (err instanceof AccountClientError) {
        console.error(
          JSON.stringify({
            level: "error",
            service: "agents",
            message: `Failed to settle hold ${holdId} for run ${runId}`,
            status: err.status,
          }),
        );
      }
    }

    // Set last_run_at for the manual run (SPEC §6.4) — but do NOT advance
    // next_run_at (manual runs are off-schedule).
    try {
      await db`
        UPDATE agent_definitions SET
          last_run_at = now(),
          updated_at = now()
        WHERE id = ${defId}
      `;
    } catch {
      // Non-fatal: the run itself is recorded; last_run_at is best-effort.
    }
  } catch (err) {
    // Last-resort: mark the run failed so it does not linger as 'running'.
    try {
      await db`
        UPDATE agent_runs SET
          status = 'failed',
          error_message = ${(err as Error).message ?? "Background run failed"},
          finished_at = now()
        WHERE id = ${runId}
      `;
    } catch {
      // swallow — crash recovery (§6.3) will reconcile on next boot.
    }
  } finally {
    mutex.release(defId);
    args.onRunSettled?.();
  }
}

export function createRunRoutes(deps: RunRouteDeps): Hono {
  const { db, accountClient, sandbox, nodeEnv, onRunSettled } = deps;
  const mutex = deps.mutex ?? new MutexSet();
  const app = new Hono();

  // --- POST /api/agents/:id/trigger (SPEC §7.7) ---
  app.post("/api/agents/:id/trigger", async (c) => {
    const defId = c.req.param("id");
    const auth = getAuth(c);
    if (!auth?.isOwner) {
      return c.json({ error: "Only owners can trigger agents" }, 403);
    }
    const callerIsMaster = auth.isMaster ?? false;
    const callerSpecialistId = auth.specialistId ?? null;

    // Tenancy check (SPEC §4.2): only the owning account (or master) may
    // trigger. Constrain the lookup via the account.specialists join; a
    // cross-tenant owner gets zero rows → 404, before any hold is placed.
    const defRows = callerIsMaster
      ? await db`
          SELECT d.* FROM agent_definitions d
          WHERE d.id = ${defId} AND d.deleted_at IS NULL
        `
      : await db`
          SELECT d.* FROM agent_definitions d
          JOIN account.specialists s ON s.id = d.specialist_id
            AND s.owner_id = ${callerSpecialistId}
          WHERE d.id = ${defId} AND d.deleted_at IS NULL
        `;
    if (defRows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = defRows[0];

    // Check for running runs (SPEC §6.4 step 2 — at-most-once).
    const runRows = await db`
      SELECT id FROM agent_runs
      WHERE definition_id = ${defId} AND status = 'running'
      LIMIT 1
    `;
    if (runRows.length > 0) {
      return c.json({ error: "A run is already in progress" }, 409);
    }

    // Acquire the shared at-most-once mutex (SPEC §6.4 step 3). The cron
    // scheduler holds the same lock set, so this closes the TOCTOU window
    // between the running-row check above and the INSERT below.
    if (!mutex.tryAcquire(defId)) {
      return c.json({ error: "A run is already in progress" }, 409);
    }

    // From here on, any early return must release the mutex.
    try {
      // Pre-generate the run id (SPEC §6.4 step 4) so the hold identifier
      // `agent-run-<run_id>` is stable across hold/insert/settle.
      const [{ id: runId }] = await db`SELECT gen_random_uuid() as id`;

      // Place hold via shared AccountClient (SPEC §6.2 step 1 / §6.4 step 5).
      let holdId: string;
      try {
        const holdResult = await accountClient.createHold({
          specialistId: def.specialist_id,
          costMills: Number(def.hold_cost_mills),
          identifier: `agent-run-${runId}`,
          ttlSeconds: Math.ceil((Number(def.timeout_ms) + 30000) / 1000),
        });

        // Account returns { placed, hold_id } or throws.
        const placed = (holdResult as { placed?: boolean }).placed;
        const newHoldId = (holdResult as { hold_id?: string }).hold_id;

        if (placed === false || !newHoldId) {
          const reason =
            (holdResult as { reason?: string }).reason ?? "hold failed";
          const errorMessage = `Hold failed: ${reason}`;

          await db`
            INSERT INTO agent_runs (id, definition_id, trigger, status, error_message, started_at, finished_at, duration_ms)
            VALUES (${runId}, ${defId}, 'manual', 'skipped', ${errorMessage}, now(), now(), 0)
          `;

          mutex.release(defId);
          return c.json(
            { run_id: runId, status: "skipped", error: errorMessage },
            200,
          );
        }
        holdId = newHoldId;
      } catch (err) {
        if (err instanceof AccountClientError) {
          const errorMessage = "Account service unreachable";
          await db`
            INSERT INTO agent_runs (id, definition_id, trigger, status, error_message, started_at, finished_at, duration_ms)
            VALUES (${runId}, ${defId}, 'manual', 'skipped', ${errorMessage}, now(), now(), 0)
          `;
          mutex.release(defId);
          return c.json(
            { run_id: runId, status: "skipped", error: errorMessage },
            200,
          );
        }
        mutex.release(defId);
        throw err;
      }

      // Insert the running run row (SPEC §6.4 step 6). The unique partial
      // index (§2.2.2) is the DB-level at-most-once guard: a concurrent
      // inserter that already created a 'running' row for this definition
      // makes this INSERT raise a unique-violation → 409.
      try {
        await db`
          INSERT INTO agent_runs (id, definition_id, trigger, status, hold_id, started_at)
          VALUES (${runId}, ${defId}, 'manual', 'running', ${holdId}, now())
        `;
      } catch (err) {
        // Release the hold we placed; the row never went 'running'.
        try {
          await accountClient.releaseHold(holdId);
        } catch {
          // Best-effort; hold TTL provides natural safety.
        }
        mutex.release(defId);
        if (isUniqueViolation(err)) {
          return c.json({ error: "A run is already in progress" }, 409);
        }
        throw err;
      }

      // Fire the sandbox execution as a fire-and-forget background task
      // (SPEC §6.4 step 7). The HTTP response is NOT blocked on the script.
      void runInBackground({
        db,
        accountClient,
        sandbox,
        nodeEnv,
        mutex,
        def: def as unknown as {
          id: string;
          script: string;
          env: unknown;
          timeout_ms: number | string;
        },
        runId,
        holdId,
        ...(onRunSettled ? { onRunSettled } : {}),
      });

      // Return 202 immediately while the run is in flight (SPEC §6.4 step 7 / §7.7).
      return c.json({ run_id: runId, status: "running" }, 202);
    } catch (err) {
      // Defensive: any unexpected throw before the background task is fired
      // must not leave the mutex held.
      if (mutex.isHeld(defId)) mutex.release(defId);
      throw err;
    }
  });

  // --- GET /api/agents/:id/runs (SPEC §7.8) ---
  app.get("/api/agents/:id/runs", async (c) => {
    const defId = c.req.param("id");
    const auth = getAuth(c);
    const callerSpecialistId = auth?.specialistId ?? null;
    const callerIsOwner = auth?.isOwner ?? false;
    const callerIsMaster = auth?.isMaster ?? false;

    // Resolve the definition and its owner via the account.specialists
    // join (SPEC §4.2 tenancy check).
    const defRows = await db`
      SELECT d.*, s.owner_id AS owner_specialist_id
      FROM agent_definitions d
      LEFT JOIN account.specialists s ON s.id = d.specialist_id
      WHERE d.id = ${defId}
    `;
    if (defRows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = defRows[0];

    // Tenancy check (SPEC §4.2): master bypasses; an owner must own *this*
    // agent; the agent's own specialist may self-read. Cross-tenant → 404.
    const ownsThisAgent =
      callerIsOwner && def.owner_specialist_id === callerSpecialistId;
    const isOwnSpecialist = callerSpecialistId === def.specialist_id;
    if (!callerIsMaster && !ownsThisAgent && !isOwnSpecialist) {
      return c.json({ error: "Not found" }, 404);
    }

    // Query runs
    const statusFilter = c.req.query("status");
    const limit = Math.min(parseInt(c.req.query("limit") ?? "25", 10), 100);
    const before = c.req.query("before");

    let runs;
    if (statusFilter && before) {
      runs = await db`
        SELECT * FROM agent_runs
        WHERE definition_id = ${defId}
          AND status = ${statusFilter}
          AND started_at < ${new Date(before)}
        ORDER BY started_at DESC
        LIMIT ${limit}
      `;
    } else if (statusFilter) {
      runs = await db`
        SELECT * FROM agent_runs
        WHERE definition_id = ${defId}
          AND status = ${statusFilter}
        ORDER BY started_at DESC
        LIMIT ${limit}
      `;
    } else if (before) {
      runs = await db`
        SELECT * FROM agent_runs
        WHERE definition_id = ${defId}
          AND started_at < ${new Date(before)}
        ORDER BY started_at DESC
        LIMIT ${limit}
      `;
    } else {
      runs = await db`
        SELECT * FROM agent_runs
        WHERE definition_id = ${defId}
        ORDER BY started_at DESC
        LIMIT ${limit}
      `;
    }

    const next_before =
      runs.length === limit
        ? runs[runs.length - 1].started_at instanceof Date
          ? runs[runs.length - 1].started_at.toISOString()
          : runs[runs.length - 1].started_at
        : null;

    return c.json({ runs, next_before });
  });

  // --- GET /api/agents/:id/runs/:runId (SPEC §7.9) ---
  app.get("/api/agents/:id/runs/:runId", async (c) => {
    const defId = c.req.param("id");
    const runId = c.req.param("runId");
    const auth = getAuth(c);
    const callerSpecialistId = auth?.specialistId ?? null;
    const callerIsOwner = auth?.isOwner ?? false;
    const callerIsMaster = auth?.isMaster ?? false;

    // Resolve the definition and its owner via the account.specialists
    // join (SPEC §4.2 tenancy check).
    const defRows = await db`
      SELECT d.*, s.owner_id AS owner_specialist_id
      FROM agent_definitions d
      LEFT JOIN account.specialists s ON s.id = d.specialist_id
      WHERE d.id = ${defId}
    `;
    if (defRows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = defRows[0];

    // Tenancy check (SPEC §4.2): master bypasses; an owner must own *this*
    // agent; the agent's own specialist may self-read. Cross-tenant → 404.
    const ownsThisAgent =
      callerIsOwner && def.owner_specialist_id === callerSpecialistId;
    const isOwnSpecialist = callerSpecialistId === def.specialist_id;
    if (!callerIsMaster && !ownsThisAgent && !isOwnSpecialist) {
      return c.json({ error: "Not found" }, 404);
    }

    // Look up the run
    const runRows = await db`
      SELECT * FROM agent_runs
      WHERE id = ${runId} AND definition_id = ${defId}
    `;
    if (runRows.length === 0) {
      return c.json({ error: "Run not found" }, 404);
    }

    return c.json({ run: runRows[0] });
  });

  return app;
}
