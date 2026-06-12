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
import { createFetchBridge } from "../lib/fetch-bridge.js";

export interface RunRouteDeps {
  db: postgres.Sql;
  accountClient: AccountClient;
  sandbox: SandboxExecutor;
  nodeEnv: string;
}

export function createRunRoutes(deps: RunRouteDeps): Hono {
  const { db, accountClient, sandbox, nodeEnv } = deps;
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

    // Check for running runs (SPEC §6.4 at-most-once)
    const runRows = await db`
      SELECT id FROM agent_runs
      WHERE definition_id = ${defId} AND status = 'running'
      LIMIT 1
    `;
    if (runRows.length > 0) {
      return c.json({ error: "A run is already in progress" }, 409);
    }

    // Generate a run id up front so we can use it in the hold identifier
    const [{ id: runId }] = await db`SELECT gen_random_uuid() as id`;

    // Place hold via shared AccountClient (SPEC §6.2 step 1)
    let holdId: string;
    try {
      const holdResult = await accountClient.createHold({
        specialistId: def.specialist_id,
        costMills: Number(def.hold_cost_mills),
        identifier: `agent-run-${runId}`,
        ttlSeconds: Math.ceil((Number(def.timeout_ms) + 30000) / 1000),
      });

      // Account returns { placed, hold_id } or throws
      const placed = (holdResult as { placed?: boolean }).placed;
      const newHoldId = (holdResult as { hold_id?: string }).hold_id;

      if (placed === false || !newHoldId) {
        const reason = (holdResult as { reason?: string }).reason ?? "hold failed";
        const errorMessage = `Hold failed: ${reason}`;

        await db`
          INSERT INTO agent_runs (id, definition_id, trigger, status, error_message, started_at, finished_at, duration_ms)
          VALUES (${runId}, ${defId}, 'manual', 'skipped', ${errorMessage}, now(), now(), 0)
        `;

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
        return c.json(
          { run_id: runId, status: "skipped", error: errorMessage },
          200,
        );
      }
      throw err;
    }

    // Insert running run
    await db`
      INSERT INTO agent_runs (id, definition_id, trigger, status, hold_id, started_at)
      VALUES (${runId}, ${defId}, 'manual', 'running', ${holdId}, now())
    `;

    // Execute in sandbox (async but blocking for manual trigger)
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

    // Terminal transition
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

    // Settle hold via shared AccountClient (SPEC §6.2 step 5)
    try {
      await accountClient.settleHold(holdId, {
        identifier: `agent-run-${runId}`,
      });
    } catch (err) {
      // Log but don't fail the request — hold TTL causes natural expiry
      if (err instanceof AccountClientError) {
        console.error(JSON.stringify({
          level: "error", service: "agents",
          message: `Failed to settle hold ${holdId} for run ${runId}`,
          status: err.status,
        }));
      }
    }

    return c.json({ run_id: runId, status: "running" }, 202);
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
