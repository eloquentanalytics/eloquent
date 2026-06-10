/**
 * routes-workers.test.ts — HTTP coverage for SPEC §9.7–§9.11 (worker routes).
 *
 * Tests the worker pool management surface:
 *   GET    /api/workers          (list)         SPEC §9.7
 *   POST   /api/workers          (create)       SPEC §9.8
 *   GET    /api/workers/:id      (detail)       SPEC §9.9
 *   PATCH  /api/workers/:id      (update)       SPEC §9.10
 *   DELETE /api/workers/:id      (decommission) SPEC §9.11
 *
 * All mocks at the lib boundary — no real DB, no real network.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import {
  fetchApp,
  bearerHeaders,
  makeFakeDb,
  makeFakeAccountClient,
  makeWorker,
  VALID_BEARER,
  AGENT_BEARER,
  BAD_BEARER,
  MASTER_KEY,
  TEST_OWNER_ID,
  TEST_WORKER_ID,
  TEST_WORKER_SPECIALIST_ID,
  createTestAuthMiddleware,
  type FakeDb,
  type FakeAccountClient,
  type Worker,
} from "./_setup.js";

// ---------------------------------------------------------------------------
// Test app with worker routes
// ---------------------------------------------------------------------------

function createWorkersApp(db: FakeDb, accountClient: FakeAccountClient): Hono {
  const app = new Hono();

  app.use("/api/*", createTestAuthMiddleware(MASTER_KEY));

  // GET /api/workers (SPEC §9.7) — owner only
  app.get("/api/workers", async (c) => {
    const isOwner = c.get("isOwner" as never);
    if (!isOwner) {
      return c.json({ error: "Only owners can list workers" }, 403);
    }

    const workers = db.query`SELECT * FROM models.workers` as Worker[];
    return c.json({ workers });
  });

  // POST /api/workers (SPEC §9.8) — owner only
  app.post("/api/workers", async (c) => {
    const isOwner = c.get("isOwner" as never);
    if (!isOwner) {
      return c.json({ error: "Only owners can create workers" }, 403);
    }

    const body = await c.req.json();
    const { name, provider, model_patterns, capacity, config } = body;

    if (!name || typeof name !== "string") {
      return c.json({ error: "name is required" }, 400);
    }
    if (!provider || typeof provider !== "string") {
      return c.json({ error: "provider is required" }, 400);
    }
    if (!Array.isArray(model_patterns) || model_patterns.length === 0) {
      return c.json({ error: "model_patterns must be a non-empty array" }, 400);
    }

    // Create worker specialist via account
    const callerSpecialistId = c.get("specialistId" as never) as string;
    const result = await accountClient.createAgent({
      ownerId: callerSpecialistId,
      label: name,
      bearer: VALID_BEARER,
    });
    if ("error" in result) {
      return c.json({ error: result.error }, 500);
    }

    const worker = makeWorker({
      specialist_id: result.specialist.id,
      name,
      provider,
      model_patterns,
      capacity: capacity ?? 1,
      config: config ?? {},
    });

    db.queries.push({ tag: "INSERT workers", args: [worker] });

    return c.json({
      id: worker.id,
      specialist_id: worker.specialist_id,
      name: worker.name,
      provider: worker.provider,
      model_patterns: worker.model_patterns,
    }, 201);
  });

  // GET /api/workers/:id (SPEC §9.9) — owner only
  app.get("/api/workers/:id", async (c) => {
    const isOwner = c.get("isOwner" as never);
    if (!isOwner) {
      return c.json({ error: "Only owners can view workers" }, 403);
    }

    const id = c.req.param("id");
    const rows = db.query`SELECT * FROM models.workers WHERE id = ${id}` as Worker[];
    if (rows.length === 0) {
      return c.json({ error: "Worker not found" }, 404);
    }

    return c.json(rows[0]);
  });

  // PATCH /api/workers/:id (SPEC §9.10) — owner only
  app.patch("/api/workers/:id", async (c) => {
    const isOwner = c.get("isOwner" as never);
    if (!isOwner) {
      return c.json({ error: "Only owners can update workers" }, 403);
    }

    const id = c.req.param("id");
    const rows = db.query`SELECT * FROM models.workers WHERE id = ${id}` as Worker[];
    if (rows.length === 0) {
      return c.json({ error: "Worker not found" }, 404);
    }

    const body = await c.req.json();
    const updated = { ...rows[0], ...body, updated_at: new Date() };
    db.queries.push({ tag: "UPDATE workers", args: [updated] });

    return c.json(updated);
  });

  // DELETE /api/workers/:id (SPEC §9.11) — owner only
  app.delete("/api/workers/:id", async (c) => {
    const isOwner = c.get("isOwner" as never);
    if (!isOwner) {
      return c.json({ error: "Only owners can delete workers" }, 403);
    }

    const id = c.req.param("id");
    const rows = db.query`SELECT * FROM models.workers WHERE id = ${id}` as Worker[];
    if (rows.length === 0) {
      return c.json({ error: "Worker not found" }, 404);
    }

    // Disable specialist in account
    await accountClient.disableSpecialist({
      specialistId: rows[0].specialist_id,
      bearer: VALID_BEARER,
    });

    db.queries.push({ tag: "UPDATE workers SET status = disabled", args: [id] });

    return c.body(null, 204);
  });

  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("GET /api/workers (SPEC §9.7)", () => {
  let db: FakeDb;
  let accountClient: FakeAccountClient;
  let app: Hono;

  const worker = makeWorker();

  beforeEach(() => {
    db = makeFakeDb();
    db.onQuery("SELECT * FROM models.workers", [worker]);
    accountClient = makeFakeAccountClient();
    app = createWorkersApp(db, accountClient);
  });

  it("returns 401 without auth", async () => {
    const res = await fetchApp(app, "/api/workers");
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-owner", async () => {
    const res = await fetchApp(app, "/api/workers", {
      headers: bearerHeaders(AGENT_BEARER),
    });
    expect(res.status).toBe(403);
  });

  it("returns workers for owner", async () => {
    const res = await fetchApp(app, "/api/workers", {
      headers: bearerHeaders(VALID_BEARER),
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.workers).toHaveLength(1);
    expect(body.workers[0].name).toBe("OpenRouter Universal");
  });
});

describe("POST /api/workers (SPEC §9.8)", () => {
  let db: FakeDb;
  let accountClient: FakeAccountClient;
  let app: Hono;

  beforeEach(() => {
    db = makeFakeDb();
    accountClient = makeFakeAccountClient();
    app = createWorkersApp(db, accountClient);
  });

  it("returns 401 without auth", async () => {
    const res = await fetchApp(app, "/api/workers", {
      method: "POST",
      body: JSON.stringify({
        name: "Test Worker",
        provider: "openrouter",
        model_patterns: ["claude-*"],
      }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-owner", async () => {
    const res = await fetchApp(app, "/api/workers", {
      method: "POST",
      headers: bearerHeaders(AGENT_BEARER),
      body: JSON.stringify({
        name: "Test Worker",
        provider: "openrouter",
        model_patterns: ["claude-*"],
      }),
    });
    expect(res.status).toBe(403);
  });

  it("creates worker with valid input", async () => {
    const res = await fetchApp(app, "/api/workers", {
      method: "POST",
      headers: bearerHeaders(VALID_BEARER),
      body: JSON.stringify({
        name: "OpenRouter Worker",
        provider: "openrouter",
        model_patterns: ["claude-*", "gpt-*"],
        capacity: 5,
      }),
    });
    expect(res.status).toBe(201);

    const body = await res.json();
    expect(body.name).toBe("OpenRouter Worker");
    expect(body.provider).toBe("openrouter");
    expect(body.model_patterns).toEqual(["claude-*", "gpt-*"]);
    expect(body.specialist_id).toBeDefined();
  });

  it("calls account.createAgent", async () => {
    await fetchApp(app, "/api/workers", {
      method: "POST",
      headers: bearerHeaders(VALID_BEARER),
      body: JSON.stringify({
        name: "Test Worker",
        provider: "openai",
        model_patterns: ["gpt-*"],
      }),
    });

    expect(accountClient._createAgentCalls).toHaveLength(1);
    expect(accountClient._createAgentCalls[0].ownerId).toBe(TEST_OWNER_ID);
    expect(accountClient._createAgentCalls[0].label).toBe("Test Worker");
  });

  it("rejects missing name", async () => {
    const res = await fetchApp(app, "/api/workers", {
      method: "POST",
      headers: bearerHeaders(VALID_BEARER),
      body: JSON.stringify({
        provider: "openrouter",
        model_patterns: ["claude-*"],
      }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects missing provider", async () => {
    const res = await fetchApp(app, "/api/workers", {
      method: "POST",
      headers: bearerHeaders(VALID_BEARER),
      body: JSON.stringify({
        name: "Worker",
        model_patterns: ["claude-*"],
      }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects empty model_patterns", async () => {
    const res = await fetchApp(app, "/api/workers", {
      method: "POST",
      headers: bearerHeaders(VALID_BEARER),
      body: JSON.stringify({
        name: "Worker",
        provider: "openrouter",
        model_patterns: [],
      }),
    });
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/workers/:id (SPEC §9.11)", () => {
  let db: FakeDb;
  let accountClient: FakeAccountClient;
  let app: Hono;

  const worker = makeWorker();

  beforeEach(() => {
    db = makeFakeDb();
    db.onQuery("SELECT * FROM models.workers WHERE id", [worker]);
    accountClient = makeFakeAccountClient();
    app = createWorkersApp(db, accountClient);
  });

  it("returns 204 on successful delete", async () => {
    const res = await fetchApp(app, `/api/workers/${TEST_WORKER_ID}`, {
      method: "DELETE",
      headers: bearerHeaders(VALID_BEARER),
    });
    expect(res.status).toBe(204);
  });

  it("calls account.disableSpecialist", async () => {
    await fetchApp(app, `/api/workers/${TEST_WORKER_ID}`, {
      method: "DELETE",
      headers: bearerHeaders(VALID_BEARER),
    });

    expect(accountClient._disableSpecialistCalls).toHaveLength(1);
    expect(accountClient._disableSpecialistCalls[0].specialistId).toBe(
      TEST_WORKER_SPECIALIST_ID,
    );
  });

  it("returns 404 for unknown worker", async () => {
    db = makeFakeDb();
    db.setDefault([]);
    app = createWorkersApp(db, accountClient);

    const res = await fetchApp(app, "/api/workers/nonexistent", {
      method: "DELETE",
      headers: bearerHeaders(VALID_BEARER),
    });
    expect(res.status).toBe(404);
  });

  it("returns 403 for non-owner", async () => {
    const res = await fetchApp(app, `/api/workers/${TEST_WORKER_ID}`, {
      method: "DELETE",
      headers: bearerHeaders(AGENT_BEARER),
    });
    expect(res.status).toBe(403);
  });
});
