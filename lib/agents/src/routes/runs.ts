/**
 * Run routes (SPEC §7.7-§7.9).
 *
 * POST /api/agents/:id/trigger       — manual trigger   (§7.7)
 * GET  /api/agents/:id/runs          — run history      (§7.8)
 * GET  /api/agents/:id/runs/:runId   — run detail       (§7.9)
 */

import { Hono } from "hono";
import type postgres from "postgres";
import type { AccountClient } from "../lib/account-client.js";
import type { SandboxExecutor } from "../lib/sandbox.js";
import { createFetchBridge } from "../lib/fetch-bridge.js";

export interface RunRouteDeps {
  db: postgres.Sql;
  accountClient: AccountClient;
  sandbox: SandboxExecutor;
  accountApiKey: string;
  nodeEnv: string;
}

export function createRunRoutes(deps: RunRouteDeps): Hono {
  const { db, accountClient, sandbox, accountApiKey, nodeEnv } = deps;
  const app = new Hono();

  // --- POST /api/agents/:id/trigger (SPEC §7.7) ---
  app.post("/api/agents/:id/trigger", async (c) => {
    const defId = c.req.param("id");
    const callerIsOwner = c.get("isOwner" as never) as boolean;
    if (!callerIsOwner) {
      return c.json({ error: "Only owners can trigger agents" }, 403);
    }

    // Look up the definition
    const defRows = await db`
      SELECT * FROM agent_definitions
      WHERE id = ${defId} AND deleted_at IS NULL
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

    // Place hold
    const holdResult = await accountClient.placeHold({
      specialistId: def.specialist_id,
      costMills: Number(def.hold_cost_mills),
      identifier: `agent-run-${runId}`,
      ttlSeconds: Math.ceil((Number(def.timeout_ms) + 30000) / 1000),
      bearer: accountApiKey,
    });

    if (!holdResult.placed) {
      // Skipped run
      const errorMessage =
        "reason" in holdResult
          ? `Hold failed: ${holdResult.reason}`
          : "Hold failed";

      await db`
        INSERT INTO agent_runs (id, definition_id, trigger, status, error_message, started_at, finished_at, duration_ms)
        VALUES (${runId}, ${defId}, 'manual', 'skipped', ${errorMessage}, now(), now(), 0)
      `;

      return c.json(
        { run_id: runId, status: "skipped", error: errorMessage },
        200,
      );
    }

    const holdId = holdResult.holdId;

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

    // Settle hold
    try {
      await accountClient.settleHold({
        holdId,
        identifier: `agent-run-${runId}`,
        bearer: accountApiKey,
      });
    } catch {
      // Log but don't fail
      console.error(`Failed to settle hold ${holdId} for run ${runId}`);
    }

    return c.json({ run_id: runId, status: "running" }, 202);
  });

  // --- GET /api/agents/:id/runs (SPEC §7.8) ---
  app.get("/api/agents/:id/runs", async (c) => {
    const defId = c.req.param("id");
    const callerSpecialistId = c.get("specialistId" as never) as string;
    const callerIsOwner = c.get("isOwner" as never) as boolean;

    // Look up the definition
    const defRows = await db`
      SELECT * FROM agent_definitions WHERE id = ${defId}
    `;
    if (defRows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = defRows[0];

    // Auth: owner or the definition's own specialist
    if (!callerIsOwner && callerSpecialistId !== def.specialist_id) {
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
    const callerSpecialistId = c.get("specialistId" as never) as string;
    const callerIsOwner = c.get("isOwner" as never) as boolean;

    // Look up the definition
    const defRows = await db`
      SELECT * FROM agent_definitions WHERE id = ${defId}
    `;
    if (defRows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = defRows[0];

    // Auth: owner or the definition's own specialist
    if (!callerIsOwner && callerSpecialistId !== def.specialist_id) {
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
