/**
 * Agent definition CRUD routes (SPEC §7.2-§7.6).
 *
 * POST   /api/agents       — create   (§7.2)
 * GET    /api/agents       — list     (§7.3)
 * GET    /api/agents/:id   — detail   (§7.4)
 * PATCH  /api/agents/:id   — update   (§7.5)
 * DELETE /api/agents/:id   — delete   (§7.6)
 */

import { Hono } from "hono";
import type postgres from "postgres";
import {
  getAuth,
  type AccountClient,
  AccountClientError,
} from "eloquentsurfaces/auth";
import { MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, DEFAULT_HOLD_COST_MILLS } from "../config.js";
import { validateCron } from "../lib/cron.js";

export interface AgentRouteDeps {
  db: postgres.Sql;
  accountClient: AccountClient;
}

export function createAgentRoutes(deps: AgentRouteDeps): Hono {
  const { db, accountClient } = deps;
  const app = new Hono();

  // --- POST /api/agents (SPEC §7.2) ---
  app.post("/api/agents", async (c) => {
    const auth = getAuth(c);
    if (!auth?.isOwner) {
      return c.json({ error: "Only owners can create agents" }, 403);
    }

    const body = await c.req.json();
    const { name, script, cron_expression } = body;

    // Required field validation
    if (!name || typeof name !== "string") {
      return c.json({ error: "name is required" }, 400);
    }
    if (!script || typeof script !== "string") {
      return c.json({ error: "script is required" }, 400);
    }
    if (!cron_expression || typeof cron_expression !== "string") {
      return c.json({ error: "cron_expression is required" }, 400);
    }

    // Cron validation (SPEC §7.2 step 1) — full parse via croner
    const cronError = validateCron(cron_expression);
    if (cronError) {
      return c.json({ error: cronError }, 422);
    }

    // Timezone validation (SPEC §7.2 step 2)
    const timezone = body.timezone ?? "UTC";
    try {
      Intl.DateTimeFormat(undefined, { timeZone: timezone });
    } catch {
      return c.json({ error: `Invalid timezone: ${timezone}` }, 422);
    }

    // Create agent specialist via shared AccountClient (SPEC §7.2 step 4)
    const callerSpecialistId = auth.specialistId;
    let agentSpecialist: { id: string };
    try {
      const result = await accountClient.createAgentSpecialist({
        ownerId: callerSpecialistId!,
        label: name,
      });
      agentSpecialist = (result as { specialist: { id: string } }).specialist;
    } catch (err) {
      if (err instanceof AccountClientError) {
        return c.json({ error: "account service unavailable" }, 502);
      }
      throw err;
    }

    // Clamp timeout_ms (SPEC §7.2 step 3)
    const timeout_ms = Math.min(
      Math.max(body.timeout_ms ?? DEFAULT_TIMEOUT_MS, 1000),
      MAX_TIMEOUT_MS,
    );

    const now = new Date();
    const hold_cost_mills = body.hold_cost_mills ?? DEFAULT_HOLD_COST_MILLS;
    const env = body.env ?? {};
    const description = body.description ?? null;
    const enabled = body.enabled === true;

    // Compute next_run_at if enabled
    let enabled_at: Date | null = null;
    let next_run_at: Date | null = null;
    if (enabled) {
      enabled_at = now;
      // Compute next run using cron
      try {
        const { computeNextRun } = await import("../lib/cron.js");
        next_run_at = computeNextRun(cron_expression, timezone, now);
      } catch {
        next_run_at = new Date(now.getTime() + 86400000); // fallback
      }
    }

    // Insert the definition
    const [definition] = await db`
      INSERT INTO agent_definitions
        (specialist_id, name, description, script, cron_expression, timezone,
         timeout_ms, hold_cost_mills, env, enabled_at, next_run_at, created_at, updated_at)
      VALUES
        (${agentSpecialist.id}, ${name}, ${description}, ${script},
         ${cron_expression}, ${timezone}, ${timeout_ms}, ${hold_cost_mills},
         ${JSON.stringify(env)}, ${enabled_at}, ${next_run_at}, ${now}, ${now})
      RETURNING *
    `;

    return c.json({ definition }, 201);
  });

  // --- GET /api/agents (SPEC §7.3) ---
  app.get("/api/agents", async (c) => {
    const auth = getAuth(c);
    if (!auth?.isOwner) {
      return c.json({ error: "Only owners can list agents" }, 403);
    }

    const enabledParam = c.req.query("enabled");
    const limit = Math.min(parseInt(c.req.query("limit") ?? "50", 10), 100);
    const before = c.req.query("before");
    const callerSpecialistId = auth.specialistId;

    let definitions;
    if (enabledParam === "true") {
      if (before) {
        definitions = await db`
          SELECT d.* FROM agent_definitions d
          JOIN account.specialists s ON s.id = d.specialist_id
          WHERE s.owner_id = ${callerSpecialistId}
            AND d.deleted_at IS NULL
            AND d.enabled_at IS NOT NULL
            AND d.created_at < ${new Date(before)}
          ORDER BY d.created_at DESC
          LIMIT ${limit}
        `;
      } else {
        definitions = await db`
          SELECT d.* FROM agent_definitions d
          JOIN account.specialists s ON s.id = d.specialist_id
          WHERE s.owner_id = ${callerSpecialistId}
            AND d.deleted_at IS NULL
            AND d.enabled_at IS NOT NULL
          ORDER BY d.created_at DESC
          LIMIT ${limit}
        `;
      }
    } else if (enabledParam === "false") {
      if (before) {
        definitions = await db`
          SELECT d.* FROM agent_definitions d
          JOIN account.specialists s ON s.id = d.specialist_id
          WHERE s.owner_id = ${callerSpecialistId}
            AND d.deleted_at IS NULL
            AND d.enabled_at IS NULL
            AND d.created_at < ${new Date(before)}
          ORDER BY d.created_at DESC
          LIMIT ${limit}
        `;
      } else {
        definitions = await db`
          SELECT d.* FROM agent_definitions d
          JOIN account.specialists s ON s.id = d.specialist_id
          WHERE s.owner_id = ${callerSpecialistId}
            AND d.deleted_at IS NULL
            AND d.enabled_at IS NULL
          ORDER BY d.created_at DESC
          LIMIT ${limit}
        `;
      }
    } else {
      if (before) {
        definitions = await db`
          SELECT d.* FROM agent_definitions d
          JOIN account.specialists s ON s.id = d.specialist_id
          WHERE s.owner_id = ${callerSpecialistId}
            AND d.deleted_at IS NULL
            AND d.created_at < ${new Date(before)}
          ORDER BY d.created_at DESC
          LIMIT ${limit}
        `;
      } else {
        definitions = await db`
          SELECT d.* FROM agent_definitions d
          JOIN account.specialists s ON s.id = d.specialist_id
          WHERE s.owner_id = ${callerSpecialistId}
            AND d.deleted_at IS NULL
          ORDER BY d.created_at DESC
          LIMIT ${limit}
        `;
      }
    }

    const next_before =
      definitions.length === limit
        ? definitions[definitions.length - 1].created_at instanceof Date
          ? definitions[definitions.length - 1].created_at.toISOString()
          : definitions[definitions.length - 1].created_at
        : null;

    return c.json({ definitions, next_before });
  });

  // --- GET /api/agents/:id (SPEC §7.4) ---
  app.get("/api/agents/:id", async (c) => {
    const defId = c.req.param("id");
    const auth = getAuth(c);
    const callerSpecialistId = auth?.specialistId ?? null;
    const callerIsOwner = auth?.isOwner ?? false;
    const callerIsMaster = auth?.isMaster ?? false;

    // Resolve the agent and its owner via the account.specialists join
    // (SPEC §4.2 tenancy check). owner_id is the specialist that owns the
    // agent; null when the specialist row is missing.
    const rows = await db`
      SELECT d.*, s.owner_id AS owner_specialist_id
      FROM agent_definitions d
      LEFT JOIN account.specialists s ON s.id = d.specialist_id
      WHERE d.id = ${defId} AND d.deleted_at IS NULL
    `;
    if (rows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = rows[0];

    // Tenancy check (SPEC §4.2): master bypasses; an owner must own *this*
    // agent; the agent's own specialist may self-read. Cross-tenant → 404.
    const ownsThisAgent =
      callerIsOwner && def.owner_specialist_id === callerSpecialistId;
    const isOwnSpecialist = callerSpecialistId === def.specialist_id;
    if (!callerIsMaster && !ownsThisAgent && !isOwnSpecialist) {
      return c.json({ error: "Not found" }, 404);
    }

    // Mask env values for non-owner access (SPEC §7.4)
    let env = typeof def.env === "string" ? JSON.parse(def.env) : def.env;
    if (!callerIsOwner) {
      env = Object.fromEntries(
        Object.entries(env).map(([k]) => [k, "****"]),
      );
    }

    // Compute status
    let status: "enabled" | "running" | "disabled" = "disabled";
    if (def.enabled_at) {
      status = "enabled";
    }

    // Check for running runs
    const runRows = await db`
      SELECT id FROM agent_runs
      WHERE definition_id = ${defId} AND status = 'running'
      LIMIT 1
    `;
    if (runRows.length > 0) {
      status = "running";
    }

    // Fetch the most recent run summary (SPEC §7.4).
    // The existing index `agent_runs (definition_id, started_at DESC)` supports this.
    const lastRunRows = await db`
      SELECT id, status, started_at, finished_at, duration_ms
        FROM agent_runs
       WHERE definition_id = ${defId}
       ORDER BY started_at DESC
       LIMIT 1
    `;
    const last_run = lastRunRows.length > 0 ? lastRunRows[0] : null;

    // Drop the join-only column before returning the definition.
    const { owner_specialist_id: _ownerSpecialistId, ...defOut } = def;

    return c.json({
      definition: { ...defOut, env },
      status,
      last_run,
    });
  });

  // --- PATCH /api/agents/:id (SPEC §7.5) ---
  app.patch("/api/agents/:id", async (c) => {
    const defId = c.req.param("id");
    const auth = getAuth(c);
    if (!auth?.isOwner) {
      return c.json({ error: "Only owners can update agents" }, 403);
    }
    const callerIsMaster = auth.isMaster ?? false;
    const callerSpecialistId = auth.specialistId ?? null;

    // Tenancy check (SPEC §4.2): constrain the lookup to agents owned by
    // the caller via the account.specialists join. The master key skips
    // the owner predicate. A cross-tenant owner gets zero rows → 404,
    // indistinguishable from a missing agent.
    const rows = callerIsMaster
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
    if (rows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }

    const body = await c.req.json();

    // Validate cron if provided (SPEC §7.5) — full parse via croner
    if (body.cron_expression !== undefined) {
      const cronError = validateCron(body.cron_expression);
      if (cronError) {
        return c.json({ error: cronError }, 422);
      }
    }

    // Validate timezone if provided
    if (body.timezone !== undefined) {
      try {
        Intl.DateTimeFormat(undefined, { timeZone: body.timezone });
      } catch {
        return c.json({ error: `Invalid timezone: ${body.timezone}` }, 422);
      }
    }

    // Build update fields
    const updates: Record<string, unknown> = {};
    const now = new Date();

    if (body.name !== undefined) updates.name = body.name;
    if (body.description !== undefined) updates.description = body.description;
    if (body.script !== undefined) updates.script = body.script;
    if (body.cron_expression !== undefined) updates.cron_expression = body.cron_expression;
    if (body.timezone !== undefined) updates.timezone = body.timezone;
    if (body.timeout_ms !== undefined) {
      updates.timeout_ms = Math.min(Math.max(body.timeout_ms, 1000), MAX_TIMEOUT_MS);
    }
    if (body.hold_cost_mills !== undefined) updates.hold_cost_mills = body.hold_cost_mills;
    if (body.env !== undefined) updates.env = JSON.stringify(body.env);

    // Enable/disable (SPEC §7.5)
    if (body.enabled === true) {
      updates.enabled_at = now;
      // Compute next_run_at
      const cronExpr = body.cron_expression ?? rows[0].cron_expression;
      const tz = body.timezone ?? rows[0].timezone;
      try {
        const { computeNextRun } = await import("../lib/cron.js");
        updates.next_run_at = computeNextRun(cronExpr, tz, now);
      } catch {
        updates.next_run_at = new Date(now.getTime() + 86400000);
      }
    } else if (body.enabled === false) {
      updates.enabled_at = null;
      updates.next_run_at = null;
    } else if (
      (body.cron_expression !== undefined || body.timezone !== undefined) &&
      rows[0].enabled_at !== null
    ) {
      // Recompute next_run_at if cron changed on an enabled definition
      const cronExpr = body.cron_expression ?? rows[0].cron_expression;
      const tz = body.timezone ?? rows[0].timezone;
      try {
        const { computeNextRun } = await import("../lib/cron.js");
        updates.next_run_at = computeNextRun(cronExpr, tz, now);
      } catch {
        updates.next_run_at = new Date(now.getTime() + 86400000);
      }
    }

    updates.updated_at = now;

    // Use tagged template for postgres.js
    const [updated] = await db`
      UPDATE agent_definitions SET
        name = ${updates.name ?? rows[0].name},
        description = ${updates.description ?? rows[0].description},
        script = ${updates.script ?? rows[0].script},
        cron_expression = ${updates.cron_expression ?? rows[0].cron_expression},
        timezone = ${updates.timezone ?? rows[0].timezone},
        timeout_ms = ${updates.timeout_ms ?? rows[0].timeout_ms},
        hold_cost_mills = ${updates.hold_cost_mills ?? rows[0].hold_cost_mills},
        env = ${(updates.env as string | undefined) ?? (typeof rows[0].env === "string" ? rows[0].env : JSON.stringify(rows[0].env))},
        enabled_at = ${updates.enabled_at !== undefined ? updates.enabled_at : rows[0].enabled_at},
        next_run_at = ${updates.next_run_at !== undefined ? updates.next_run_at : rows[0].next_run_at},
        updated_at = ${now}
      WHERE id = ${defId}
      RETURNING *
    `;

    // Parse env back to object if it's a string
    const definition = { ...updated };
    if (typeof definition.env === "string") {
      definition.env = JSON.parse(definition.env);
    }

    return c.json({ definition });
  });

  // --- DELETE /api/agents/:id (SPEC §7.6) ---
  app.delete("/api/agents/:id", async (c) => {
    const defId = c.req.param("id");
    const auth = getAuth(c);
    if (!auth?.isOwner) {
      return c.json({ error: "Only owners can delete agents" }, 403);
    }
    const callerIsMaster = auth.isMaster ?? false;
    const callerSpecialistId = auth.specialistId ?? null;

    // Tenancy check (SPEC §4.2): only the owning account (or master) may
    // delete. A cross-tenant owner gets zero rows → 404.
    const rows = callerIsMaster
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
    if (rows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = rows[0];

    // Check for running runs (SPEC §7.6)
    const runRows = await db`
      SELECT id FROM agent_runs
      WHERE definition_id = ${defId} AND status = 'running'
      LIMIT 1
    `;
    if (runRows.length > 0) {
      return c.json(
        { error: "Cannot delete while a run is in progress" },
        409,
      );
    }

    // Soft-delete + disable (SPEC §7.6 step 1-2)
    const now = new Date();
    await db`
      UPDATE agent_definitions SET
        deleted_at = ${now},
        enabled_at = NULL,
        updated_at = ${now}
      WHERE id = ${defId}
    `;

    // Disable specialist via shared AccountClient (SPEC §7.6 step 2)
    try {
      await accountClient.disableSpecialist(def.specialist_id);
    } catch (err) {
      if (err instanceof AccountClientError) {
        return c.json({ error: "account service unavailable" }, 502);
      }
      throw err;
    }

    return c.body(null, 204);
  });

  return app;
}
