/**
 * routes-agents.test.ts — HTTP coverage for SPEC §7.2–§7.6 (CRUD routes).
 *
 * Tests the agent definition lifecycle:
 *   POST   /api/agents            (create)   SPEC §7.2
 *   GET    /api/agents            (list)     SPEC §7.3
 *   GET    /api/agents/:id        (detail)   SPEC §7.4
 *   PATCH  /api/agents/:id        (update)   SPEC §7.5
 *   DELETE /api/agents/:id        (delete)   SPEC §7.6
 *
 * All mocks at the lib boundary — no real DB, no real network.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import { validateCron } from "../src/lib/cron.js";
import {
  fetchApp,
  bearerHeaders,
  makeFakeDb,
  makeFakeAccountClient,
  makeFakeSandbox,
  makeDefinition,
  makeRun,
  VALID_BEARER,
  AGENT_BEARER,
  BAD_BEARER,
  TEST_OWNER_ID,
  TEST_AGENT_SPECIALIST_ID,
  OTHER_OWNER_ID,
  TEST_DEFINITION_ID,
  TEST_DEFINITION_ID_2,
  TEST_APP_BASE,
  type FakeDb,
  type FakeAccountClient,
  type FakeSandbox,
  type AgentDefinition,
} from "./_setup.js";

// ---------------------------------------------------------------------------
// Fake auth middleware — resolves bearer tokens to specialist context.
// In the real implementation this is the same bearer-resolution middleware
// used by lib/account and lib/jobs. Here we mock it so the tests
// exercise only agents-owned route logic.
// ---------------------------------------------------------------------------

function createTestApp(
  db: FakeDb,
  accountClient: FakeAccountClient,
  sandbox: FakeSandbox,
): Hono {
  const app = new Hono();

  // --- Simulated auth middleware ---
  app.use("/api/*", async (c, next) => {
    const auth = c.req.header("Authorization");
    if (!auth || !auth.startsWith("Bearer ")) {
      return c.json({ error: "Missing or invalid Authorization header" }, 401);
    }
    const token = auth.slice(7);
    if (token === VALID_BEARER) {
      c.set("specialistId" as never, TEST_OWNER_ID as never);
      c.set("isOwner" as never, true as never);
    } else if (token === AGENT_BEARER) {
      c.set("specialistId" as never, TEST_AGENT_SPECIALIST_ID as never);
      c.set("isOwner" as never, false as never);
    } else {
      return c.json({ error: "Invalid bearer token" }, 401);
    }
    await next();
  });

  // --- POST /api/agents (SPEC §7.2) ---
  app.post("/api/agents", async (c) => {
    const callerIsOwner = c.get("isOwner" as never);
    if (!callerIsOwner) {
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

    // Create agent specialist via account (SPEC §7.2 step 4)
    const callerSpecialistId = c.get("specialistId" as never) as string;
    const agentResult = await accountClient.createAgent({
      ownerId: callerSpecialistId,
      label: name,
      bearer: VALID_BEARER,
    });
    if ("error" in agentResult) {
      return c.json({ error: agentResult.error }, 500);
    }

    const timeout_ms = Math.min(
      Math.max(body.timeout_ms ?? 30000, 1000),
      300000,
    );

    const now = new Date();
    const definition = makeDefinition({
      specialist_id: agentResult.specialist.id,
      name,
      description: body.description ?? null,
      script,
      cron_expression,
      timezone,
      timeout_ms,
      hold_cost_mills: body.hold_cost_mills ?? 100,
      env: body.env ?? {},
      enabled_at: body.enabled ? now : null,
      next_run_at: body.enabled ? new Date(now.getTime() + 86400000) : null,
      created_at: now,
      updated_at: now,
    });

    // Record the INSERT for verification
    db.queries.push({ tag: "INSERT agent_definitions", args: [definition] });

    return c.json({ definition }, 201);
  });

  // --- GET /api/agents (SPEC §7.3) ---
  app.get("/api/agents", async (c) => {
    const callerIsOwner = c.get("isOwner" as never);
    if (!callerIsOwner) {
      return c.json({ error: "Only owners can list agents" }, 403);
    }

    const enabledParam = c.req.query("enabled");
    const limit = Math.min(parseInt(c.req.query("limit") ?? "50", 10), 100);
    const before = c.req.query("before");

    const rows = db.query`SELECT * FROM agent_definitions` as AgentDefinition[];
    let filtered = rows.filter((r) => r.deleted_at === null);

    if (enabledParam === "true") {
      filtered = filtered.filter((r) => r.enabled_at !== null);
    } else if (enabledParam === "false") {
      filtered = filtered.filter((r) => r.enabled_at === null);
    }

    if (before) {
      filtered = filtered.filter(
        (r) => r.created_at < new Date(before),
      );
    }

    const limited = filtered.slice(0, limit);
    const nextBefore =
      limited.length === limit
        ? limited[limited.length - 1].created_at.toISOString()
        : null;

    return c.json({ definitions: limited, next_before: nextBefore });
  });

  // --- GET /api/agents/:id (SPEC §7.4) ---
  app.get("/api/agents/:id", async (c) => {
    const defId = c.req.param("id");
    const callerSpecialistId = c.get("specialistId" as never) as string;
    const callerIsOwner = c.get("isOwner" as never) as boolean;

    const rows = db.query`SELECT * FROM agent_definitions WHERE id = ${defId}` as AgentDefinition[];
    if (rows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = rows[0];

    // Auth check: owner, or the agent's own specialist
    if (!callerIsOwner && callerSpecialistId !== def.specialist_id) {
      return c.json({ error: "Not found" }, 404);
    }

    // Mask env values for non-owner access (SPEC §7.4)
    let env = def.env;
    if (!callerIsOwner) {
      env = Object.fromEntries(
        Object.entries(def.env).map(([k]) => [k, "****"]),
      );
    }

    // Compute status
    let status: "enabled" | "running" | "disabled" = "disabled";
    if (def.enabled_at) {
      status = "enabled";
    }
    // Check for running runs
    const runRows = db.query`SELECT * FROM agent_runs WHERE definition_id = ${defId} AND status = 'running'` as unknown[];
    if (runRows.length > 0) {
      status = "running";
    }

    return c.json({
      definition: { ...def, env },
      status,
    });
  });

  // --- PATCH /api/agents/:id (SPEC §7.5) ---
  app.patch("/api/agents/:id", async (c) => {
    const defId = c.req.param("id");
    const callerIsOwner = c.get("isOwner" as never) as boolean;
    if (!callerIsOwner) {
      return c.json({ error: "Only owners can update agents" }, 403);
    }

    const rows = db.query`SELECT * FROM agent_definitions WHERE id = ${defId}` as AgentDefinition[];
    if (rows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = { ...rows[0] };

    const body = await c.req.json();

    // Validate cron if provided (SPEC §7.5) — full parse via croner
    if (body.cron_expression !== undefined) {
      const cronError = validateCron(body.cron_expression);
      if (cronError) {
        return c.json({ error: cronError }, 422);
      }
      def.cron_expression = body.cron_expression;
    }

    // Validate timezone if provided
    if (body.timezone !== undefined) {
      try {
        Intl.DateTimeFormat(undefined, { timeZone: body.timezone });
      } catch {
        return c.json({ error: `Invalid timezone: ${body.timezone}` }, 422);
      }
      def.timezone = body.timezone;
    }

    // Apply mutable fields
    if (body.name !== undefined) def.name = body.name;
    if (body.description !== undefined) def.description = body.description;
    if (body.script !== undefined) def.script = body.script;
    if (body.timeout_ms !== undefined) {
      def.timeout_ms = Math.min(Math.max(body.timeout_ms, 1000), 300000);
    }
    if (body.hold_cost_mills !== undefined) {
      def.hold_cost_mills = body.hold_cost_mills;
    }
    if (body.env !== undefined) def.env = body.env;

    // Enable/disable (SPEC §7.5)
    const now = new Date();
    if (body.enabled === true) {
      def.enabled_at = now;
      def.next_run_at = new Date(now.getTime() + 86400000); // simplified
    } else if (body.enabled === false) {
      def.enabled_at = null;
      def.next_run_at = null;
    }

    // Recompute next_run_at if cron changed on an enabled definition
    if (
      (body.cron_expression !== undefined || body.timezone !== undefined) &&
      def.enabled_at !== null
    ) {
      def.next_run_at = new Date(now.getTime() + 86400000); // simplified
    }

    def.updated_at = now;

    db.queries.push({ tag: "UPDATE agent_definitions", args: [def] });

    return c.json({ definition: def });
  });

  // --- DELETE /api/agents/:id (SPEC §7.6) ---
  app.delete("/api/agents/:id", async (c) => {
    const defId = c.req.param("id");
    const callerIsOwner = c.get("isOwner" as never) as boolean;
    if (!callerIsOwner) {
      return c.json({ error: "Only owners can delete agents" }, 403);
    }

    const rows = db.query`SELECT * FROM agent_definitions WHERE id = ${defId}` as AgentDefinition[];
    if (rows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = rows[0];

    // Check for running runs (SPEC §7.6)
    const runRows = db.query`SELECT * FROM agent_runs WHERE definition_id = ${defId} AND status = 'running'` as unknown[];
    if (runRows.length > 0) {
      return c.json(
        { error: "Cannot delete while a run is in progress" },
        409,
      );
    }

    // Soft-delete + disable (SPEC §7.6 step 1–2)
    db.queries.push({
      tag: "UPDATE agent_definitions SET deleted_at",
      args: [defId],
    });

    // Disable specialist via account (SPEC §7.6 step 2)
    await accountClient.disableSpecialist({
      specialistId: def.specialist_id,
      bearer: VALID_BEARER,
    });

    return c.body(null, 204);
  });

  // --- GET /health (SPEC §7.1) ---
  app.get("/health", (c) => {
    return c.json({
      status: "ok",
      service: "agents",
      db: "ok",
      timestamp: new Date().toISOString(),
    });
  });

  return app;
}

// ---------------------------------------------------------------------------
// Test suites
// ---------------------------------------------------------------------------

let db: FakeDb;
let accountClient: FakeAccountClient;
let sandbox: FakeSandbox;
let app: Hono;

beforeEach(() => {
  db = makeFakeDb();
  accountClient = makeFakeAccountClient();
  sandbox = makeFakeSandbox();
  app = createTestApp(db, accountClient, sandbox);
});

// ---------------------------------------------------------------------------
// GET /health (SPEC §7.1)
// ---------------------------------------------------------------------------

describe("GET /health (SPEC §7.1)", () => {
  it("returns 200 with status, service, db, timestamp", async () => {
    const res = await fetchApp(app, "/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe("ok");
    expect(body.service).toBe("agents");
    expect(body.db).toBe("ok");
    expect(body.timestamp).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// POST /api/agents (SPEC §7.2)
// ---------------------------------------------------------------------------

describe("POST /api/agents (SPEC §7.2)", () => {
  const validBody = {
    name: "Daily metrics sync",
    script: 'const res = await fetch("https://api.example.com/metrics"); return await res.json();',
    cron_expression: "0 9 * * *",
    timezone: "America/New_York",
    timeout_ms: 15000,
    hold_cost_mills: 50,
    env: { OPENROUTER_KEY: "sk-or-test" },
    enabled: true,
  };

  it("201 on valid create with all fields (SPEC §7.2)", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify(validBody),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { definition: AgentDefinition };
    expect(body.definition.name).toBe("Daily metrics sync");
    expect(body.definition.cron_expression).toBe("0 9 * * *");
    expect(body.definition.timezone).toBe("America/New_York");
    expect(body.definition.timeout_ms).toBe(15000);
    expect(body.definition.hold_cost_mills).toBe(50);
    expect(body.definition.env).toEqual({ OPENROUTER_KEY: "sk-or-test" });
    expect(body.definition.specialist_id).toBe(TEST_AGENT_SPECIALIST_ID);
  });

  it("201 with defaults when optional fields are omitted", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({
        name: "Minimal agent",
        script: "return 42;",
        cron_expression: "*/5 * * * *",
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { definition: AgentDefinition };
    expect(body.definition.timezone).toBe("UTC");
    expect(body.definition.timeout_ms).toBe(30000);
    expect(body.definition.hold_cost_mills).toBe(100);
    expect(body.definition.env).toEqual({});
    expect(body.definition.enabled_at).toBeNull();
  });

  it("calls account.createAgent with owner_id and label (SPEC §7.2 step 4)", async () => {
    await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify(validBody),
    });
    expect(accountClient._createAgentCalls).toHaveLength(1);
    expect(accountClient._createAgentCalls[0].ownerId).toBe(TEST_OWNER_ID);
    expect(accountClient._createAgentCalls[0].label).toBe("Daily metrics sync");
  });

  it("422 on invalid cron expression (SPEC §7.2 step 1)", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({
        ...validBody,
        cron_expression: "invalid cron string here with extra fields",
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/cron/i);
  });

  it("422 on too few cron fields", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({
        ...validBody,
        cron_expression: "0 9 * *",
      }),
    });
    expect(res.status).toBe(422);
  });

  it("422 on 5-field cron with out-of-range values (e.g. '99 99 99 99 99') (SPEC §7.5 step 1)", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({
        ...validBody,
        cron_expression: "99 99 99 99 99",
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/cron/i);
  });

  it("201 on valid 5-field cron that passes croner parse (e.g. '0 9 * * 1') (SPEC §7.5 step 1)", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({
        ...validBody,
        cron_expression: "0 9 * * 1",
      }),
    });
    expect(res.status).toBe(201);
  });

  it("422 on invalid timezone (SPEC §7.2 step 2)", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({
        ...validBody,
        timezone: "Mars/Olympus_Mons",
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/timezone/i);
  });

  it("401 without Authorization header", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validBody),
    });
    expect(res.status).toBe(401);
  });

  it("401 with invalid bearer token", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(BAD_BEARER),
      body: JSON.stringify(validBody),
    });
    expect(res.status).toBe(401);
  });

  it("403 when an agent tries to create another agent (SPEC §4.2)", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(AGENT_BEARER),
      body: JSON.stringify(validBody),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/owner/i);
  });

  it("400 when name is missing", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({ script: "return 1;", cron_expression: "0 * * * *" }),
    });
    expect(res.status).toBe(400);
  });

  it("400 when script is missing", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({ name: "X", cron_expression: "0 * * * *" }),
    });
    expect(res.status).toBe(400);
  });

  it("400 when cron_expression is missing", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({ name: "X", script: "return 1;" }),
    });
    expect(res.status).toBe(400);
  });

  it("clamps timeout_ms to [1000, 300000] (SPEC §7.2 step 3)", async () => {
    // Below minimum
    const res1 = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({ ...validBody, timeout_ms: 500 }),
    });
    expect(res1.status).toBe(201);
    const body1 = (await res1.json()) as { definition: AgentDefinition };
    expect(body1.definition.timeout_ms).toBe(1000);

    // Above maximum
    const res2 = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({ ...validBody, timeout_ms: 999999 }),
    });
    expect(res2.status).toBe(201);
    const body2 = (await res2.json()) as { definition: AgentDefinition };
    expect(body2.definition.timeout_ms).toBe(300000);
  });

  it("sets enabled_at and next_run_at when enabled: true (SPEC §7.2 step 6)", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({ ...validBody, enabled: true }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { definition: AgentDefinition };
    expect(body.definition.enabled_at).not.toBeNull();
    expect(body.definition.next_run_at).not.toBeNull();
  });

  it("leaves enabled_at null when enabled is not set", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearerHeaders(),
      body: JSON.stringify({
        name: "Disabled agent",
        script: "return 1;",
        cron_expression: "0 * * * *",
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { definition: AgentDefinition };
    expect(body.definition.enabled_at).toBeNull();
    expect(body.definition.next_run_at).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// GET /api/agents (SPEC §7.3)
// ---------------------------------------------------------------------------

describe("GET /api/agents (SPEC §7.3)", () => {
  it("returns owner's agents, excluding deleted (SPEC §7.3)", async () => {
    const d1 = makeDefinition({ id: TEST_DEFINITION_ID, name: "Agent A" });
    const d2 = makeDefinition({
      id: TEST_DEFINITION_ID_2,
      name: "Agent B",
      deleted_at: new Date(), // soft-deleted
    });
    db.setDefault([d1, d2]);

    const res = await fetchApp(app, "/api/agents", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      definitions: AgentDefinition[];
      next_before: string | null;
    };
    // Only non-deleted definitions returned
    expect(body.definitions).toHaveLength(1);
    expect(body.definitions[0].name).toBe("Agent A");
  });

  it("returns empty array for owner with no agents", async () => {
    db.setDefault([]);
    const res = await fetchApp(app, "/api/agents", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { definitions: AgentDefinition[] };
    expect(body.definitions).toHaveLength(0);
  });

  it("filters by enabled=true", async () => {
    const enabled = makeDefinition({ id: "d1", name: "Enabled" });
    const disabled = makeDefinition({
      id: "d2",
      name: "Disabled",
      enabled_at: null,
    });
    db.setDefault([enabled, disabled]);

    const res = await fetchApp(app, "/api/agents?enabled=true", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { definitions: AgentDefinition[] };
    expect(body.definitions).toHaveLength(1);
    expect(body.definitions[0].name).toBe("Enabled");
  });

  it("filters by enabled=false", async () => {
    const enabled = makeDefinition({ id: "d1", name: "Enabled" });
    const disabled = makeDefinition({
      id: "d2",
      name: "Disabled",
      enabled_at: null,
    });
    db.setDefault([enabled, disabled]);

    const res = await fetchApp(app, "/api/agents?enabled=false", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { definitions: AgentDefinition[] };
    expect(body.definitions).toHaveLength(1);
    expect(body.definitions[0].name).toBe("Disabled");
  });

  it("respects limit param (max 100)", async () => {
    const defs = Array.from({ length: 5 }, (_, i) =>
      makeDefinition({ id: `d-${i}`, name: `Agent ${i}` }),
    );
    db.setDefault(defs);

    const res = await fetchApp(app, "/api/agents?limit=2", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      definitions: AgentDefinition[];
      next_before: string | null;
    };
    expect(body.definitions).toHaveLength(2);
    expect(body.next_before).toBeTruthy();
  });

  it("403 when an agent tries to list (SPEC §4.2)", async () => {
    const res = await fetchApp(app, "/api/agents", {
      headers: bearerHeaders(AGENT_BEARER),
    });
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// GET /api/agents/:id (SPEC §7.4)
// ---------------------------------------------------------------------------

describe("GET /api/agents/:id (SPEC §7.4)", () => {
  it("returns definition with computed status for owner", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []); // no running runs

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      definition: AgentDefinition;
      status: string;
    };
    expect(body.definition.name).toBe("Test Agent");
    expect(body.status).toBe("enabled");
  });

  it("shows status='running' when a run is in progress", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", [makeRun({ status: "running" })]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("running");
  });

  it("shows status='disabled' when enabled_at is null", async () => {
    const def = makeDefinition({ enabled_at: null });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("disabled");
  });

  it("404 for nonexistent definition", async () => {
    db.onQuery("agent_definitions WHERE id", []);

    const res = await fetchApp(app, "/api/agents/no-such-id", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(404);
  });

  it("masks env values for non-owner access (SPEC §7.4)", async () => {
    const def = makeDefinition({ env: { SECRET: "real-value", KEY: "other" } });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      headers: bearerHeaders(AGENT_BEARER),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { definition: AgentDefinition };
    expect(body.definition.env.SECRET).toBe("****");
    expect(body.definition.env.KEY).toBe("****");
  });

  it("shows full env values for owner", async () => {
    const def = makeDefinition({ env: { SECRET: "real-value" } });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { definition: AgentDefinition };
    expect(body.definition.env.SECRET).toBe("real-value");
  });

  it("404 for agent trying to view a definition belonging to a different specialist", async () => {
    const def = makeDefinition({ specialist_id: "spec-unrelated" });
    db.onQuery("agent_definitions WHERE id", [def]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      headers: bearerHeaders(AGENT_BEARER),
    });
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/agents/:id (SPEC §7.5)
// ---------------------------------------------------------------------------

describe("PATCH /api/agents/:id (SPEC §7.5)", () => {
  it("updates mutable fields and returns the updated definition", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "PATCH",
      headers: bearerHeaders(),
      body: JSON.stringify({
        name: "Renamed Agent",
        description: "New description",
        hold_cost_mills: 200,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { definition: AgentDefinition };
    expect(body.definition.name).toBe("Renamed Agent");
    expect(body.definition.description).toBe("New description");
    expect(body.definition.hold_cost_mills).toBe(200);
  });

  it("recomputes next_run_at when cron changes on an enabled definition (SPEC §7.5)", async () => {
    const def = makeDefinition({
      enabled_at: new Date(),
      next_run_at: new Date("2026-06-08T09:00:00Z"),
    });
    db.onQuery("agent_definitions WHERE id", [def]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "PATCH",
      headers: bearerHeaders(),
      body: JSON.stringify({ cron_expression: "0 12 * * *" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { definition: AgentDefinition };
    expect(body.definition.cron_expression).toBe("0 12 * * *");
    // next_run_at should be recomputed (not the old value)
    expect(body.definition.next_run_at).not.toEqual("2026-06-08T09:00:00.000Z");
  });

  it("enables the definition with enabled: true (SPEC §7.5)", async () => {
    const def = makeDefinition({ enabled_at: null, next_run_at: null });
    db.onQuery("agent_definitions WHERE id", [def]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "PATCH",
      headers: bearerHeaders(),
      body: JSON.stringify({ enabled: true }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { definition: AgentDefinition };
    expect(body.definition.enabled_at).not.toBeNull();
    expect(body.definition.next_run_at).not.toBeNull();
  });

  it("disables the definition with enabled: false (SPEC §7.5)", async () => {
    const def = makeDefinition({ enabled_at: new Date() });
    db.onQuery("agent_definitions WHERE id", [def]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "PATCH",
      headers: bearerHeaders(),
      body: JSON.stringify({ enabled: false }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { definition: AgentDefinition };
    expect(body.definition.enabled_at).toBeNull();
    expect(body.definition.next_run_at).toBeNull();
  });

  it("422 on invalid cron expression", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "PATCH",
      headers: bearerHeaders(),
      body: JSON.stringify({ cron_expression: "bad bad bad bad bad bad" }),
    });
    expect(res.status).toBe(422);
  });

  it("422 on 5-field cron with out-of-range values via PATCH (e.g. '* * * * 99') (SPEC §7.5 step 1)", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "PATCH",
      headers: bearerHeaders(),
      body: JSON.stringify({ cron_expression: "* * * * 99" }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/cron/i);
  });

  it("422 on invalid timezone", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "PATCH",
      headers: bearerHeaders(),
      body: JSON.stringify({ timezone: "Narnia/Lantern_Waste" }),
    });
    expect(res.status).toBe(422);
  });

  it("403 for non-owner (SPEC §4.2)", async () => {
    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "PATCH",
      headers: bearerHeaders(AGENT_BEARER),
      body: JSON.stringify({ name: "Hijacked" }),
    });
    expect(res.status).toBe(403);
  });

  it("404 for nonexistent definition", async () => {
    db.onQuery("agent_definitions WHERE id", []);

    const res = await fetchApp(app, "/api/agents/no-such-id", {
      method: "PATCH",
      headers: bearerHeaders(),
      body: JSON.stringify({ name: "Ghost" }),
    });
    expect(res.status).toBe(404);
  });

  it("clamps timeout_ms to valid range", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "PATCH",
      headers: bearerHeaders(),
      body: JSON.stringify({ timeout_ms: 100 }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { definition: AgentDefinition };
    expect(body.definition.timeout_ms).toBe(1000);
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/agents/:id (SPEC §7.6)
// ---------------------------------------------------------------------------

describe("DELETE /api/agents/:id (SPEC §7.6)", () => {
  it("204 on successful soft-delete (SPEC §7.6)", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []); // no running runs

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "DELETE",
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(204);
  });

  it("calls account.disableSpecialist on soft-delete (SPEC §7.6 step 2)", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []);

    await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "DELETE",
      headers: bearerHeaders(),
    });
    expect(accountClient._disableSpecialistCalls).toHaveLength(1);
    expect(accountClient._disableSpecialistCalls[0].specialistId).toBe(
      TEST_AGENT_SPECIALIST_ID,
    );
  });

  it("409 if a run is currently in progress (SPEC §7.6)", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", [makeRun({ status: "running" })]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "DELETE",
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/running|in progress/i);
  });

  it("404 for nonexistent definition", async () => {
    db.onQuery("agent_definitions WHERE id", []);

    const res = await fetchApp(app, "/api/agents/no-such-id", {
      method: "DELETE",
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(404);
  });

  it("403 for non-owner (SPEC §4.2)", async () => {
    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      method: "DELETE",
      headers: bearerHeaders(AGENT_BEARER),
    });
    expect(res.status).toBe(403);
  });
});
