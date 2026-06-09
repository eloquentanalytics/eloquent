/**
 * Worker pool routes (SPEC §9.7–§9.11).
 *
 * GET    /api/workers          — list
 * POST   /api/workers          — create
 * GET    /api/workers/:id      — detail
 * PATCH  /api/workers/:id      — update
 * DELETE /api/workers/:id      — decommission
 */

import { Hono } from "hono";
import type postgres from "postgres";
import type { AccountClient } from "../lib/account-client.js";

export interface WorkerRouteDeps {
  db: postgres.Sql;
  accountClient: AccountClient;
  accountApiKey: string;
}

export function createWorkerRoutes(deps: WorkerRouteDeps): Hono {
  const { db, accountClient, accountApiKey } = deps;
  const app = new Hono();

  // GET /api/workers (SPEC §9.7)
  app.get("/api/workers", async (c) => {
    const isOwner = c.get("isOwner");
    if (!isOwner) {
      return c.json({ error: "Only owners can list workers" }, 403);
    }

    const specialistId = c.get("specialistId");
    let workers;
    if (specialistId) {
      // List workers owned by the caller
      workers = await db`
        SELECT w.*
        FROM workers w
        JOIN account.specialists s ON s.id = w.specialist_id
        WHERE s.owner_id = ${specialistId}
          AND w.status != 'disabled'
      `;
    } else {
      // Master key: list all workers
      workers = await db`
        SELECT * FROM workers WHERE status != 'disabled'
      `;
    }

    return c.json({ workers });
  });

  // POST /api/workers (SPEC §9.8)
  app.post("/api/workers", async (c) => {
    const isOwner = c.get("isOwner");
    if (!isOwner) {
      return c.json({ error: "Only owners can create workers" }, 403);
    }

    const body = await c.req.json();
    const { name, provider, model_patterns, capacity, config: workerConfig } = body;

    if (!name || typeof name !== "string") {
      return c.json({ error: "name is required" }, 400);
    }
    if (!provider || typeof provider !== "string") {
      return c.json({ error: "provider is required" }, 400);
    }
    if (!Array.isArray(model_patterns) || model_patterns.length === 0) {
      return c.json({ error: "model_patterns must be a non-empty array" }, 400);
    }

    const callerSpecialistId = c.get("specialistId") as string;
    const result = await accountClient.createAgent({
      ownerId: callerSpecialistId,
      label: name,
      bearer: accountApiKey,
    });

    if ("error" in result) {
      return c.json({ error: result.error }, 500);
    }

    const [worker] = await db`
      INSERT INTO workers (specialist_id, name, provider, model_patterns, capacity, config)
      VALUES (
        ${result.specialist.id},
        ${name},
        ${provider},
        ${JSON.stringify(model_patterns)},
        ${capacity ?? 1},
        ${JSON.stringify(workerConfig ?? {})}
      )
      RETURNING *
    `;

    return c.json({
      id: worker.id,
      specialist_id: worker.specialist_id,
      name: worker.name,
      provider: worker.provider,
      model_patterns: worker.model_patterns,
    }, 201);
  });

  // GET /api/workers/:id (SPEC §9.9)
  app.get("/api/workers/:id", async (c) => {
    const isOwner = c.get("isOwner");
    if (!isOwner) {
      return c.json({ error: "Only owners can view workers" }, 403);
    }

    const id = c.req.param("id");
    const rows = await db`SELECT * FROM workers WHERE id = ${id}`;

    if (rows.length === 0) {
      return c.json({ error: "Worker not found" }, 404);
    }

    return c.json(rows[0]);
  });

  // PATCH /api/workers/:id (SPEC §9.10)
  app.patch("/api/workers/:id", async (c) => {
    const isOwner = c.get("isOwner");
    if (!isOwner) {
      return c.json({ error: "Only owners can update workers" }, 403);
    }

    const id = c.req.param("id");
    const existing = await db`SELECT * FROM workers WHERE id = ${id}`;

    if (existing.length === 0) {
      return c.json({ error: "Worker not found" }, 404);
    }

    const body = await c.req.json();
    const { name, model_patterns, capacity, config: workerConfig } = body;

    const [updated] = await db`
      UPDATE workers SET
        name = COALESCE(${name ?? null}, name),
        model_patterns = COALESCE(${model_patterns ? JSON.stringify(model_patterns) : null}::jsonb, model_patterns),
        capacity = COALESCE(${capacity ?? null}, capacity),
        config = COALESCE(${workerConfig ? JSON.stringify(workerConfig) : null}::jsonb, config),
        updated_at = now()
      WHERE id = ${id}
      RETURNING *
    `;

    return c.json(updated);
  });

  // DELETE /api/workers/:id (SPEC §9.11)
  app.delete("/api/workers/:id", async (c) => {
    const isOwner = c.get("isOwner");
    if (!isOwner) {
      return c.json({ error: "Only owners can delete workers" }, 403);
    }

    const id = c.req.param("id");
    const rows = await db`SELECT * FROM workers WHERE id = ${id}`;

    if (rows.length === 0) {
      return c.json({ error: "Worker not found" }, 404);
    }

    await accountClient.disableSpecialist({
      specialistId: rows[0].specialist_id as string,
      bearer: accountApiKey,
    });

    await db`
      UPDATE workers SET status = 'disabled', updated_at = now()
      WHERE id = ${id}
    `;

    return c.body(null, 204);
  });

  return app;
}
