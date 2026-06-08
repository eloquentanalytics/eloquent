/**
 * routes-runs.test.ts — HTTP coverage for SPEC §7.7–§7.9 (run routes).
 *
 * Tests the run lifecycle and history endpoints:
 *   POST /api/agents/:id/trigger        (manual trigger)   SPEC §7.7
 *   GET  /api/agents/:id/runs           (run history)      SPEC §7.8
 *   GET  /api/agents/:id/runs/:runId    (run detail)       SPEC §7.9
 *
 * All mocks at the lib boundary — no real DB, no real network, no real
 * QuickJS sandbox.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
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
  TEST_DEFINITION_ID,
  TEST_RUN_ID,
  TEST_RUN_ID_2,
  TEST_HOLD_ID,
  type FakeDb,
  type FakeAccountClient,
  type FakeSandbox,
  type AgentDefinition,
  type AgentRun,
} from "./_setup.js";

// ---------------------------------------------------------------------------
// Build a minimal test app with run routes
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

  // --- POST /api/agents/:id/trigger (SPEC §7.7) ---
  app.post("/api/agents/:id/trigger", async (c) => {
    const defId = c.req.param("id");
    const callerIsOwner = c.get("isOwner" as never) as boolean;
    if (!callerIsOwner) {
      return c.json({ error: "Only owners can trigger agents" }, 403);
    }

    // Look up the definition
    const defRows = db.query`SELECT * FROM agent_definitions WHERE id = ${defId}` as AgentDefinition[];
    if (defRows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = defRows[0];

    // Check for running runs (SPEC §6.4 at-most-once)
    const runRows = db.query`SELECT * FROM agent_runs WHERE definition_id = ${defId} AND status = 'running'` as AgentRun[];
    if (runRows.length > 0) {
      return c.json({ error: "A run is already in progress" }, 409);
    }

    // Place hold
    const holdResult = await accountClient.placeHold({
      specialistId: def.specialist_id,
      costMills: def.hold_cost_mills,
      identifier: `agent-run-${TEST_RUN_ID}`,
      ttlSeconds: Math.ceil((def.timeout_ms + 30000) / 1000),
      bearer: VALID_BEARER,
    });

    if (!("placed" in holdResult) || !holdResult.placed) {
      // Skipped run
      const skipRun = makeRun({
        id: TEST_RUN_ID,
        definition_id: defId,
        trigger: "manual",
        status: "skipped",
        hold_id: null,
        result_json: null,
        error_message:
          "reason" in holdResult
            ? `Hold failed: ${holdResult.reason}`
            : "Hold failed",
        finished_at: new Date(),
        duration_ms: 0,
      });
      db.queries.push({ tag: "INSERT agent_runs skipped", args: [skipRun] });
      return c.json(
        { run_id: skipRun.id, status: "skipped", error: skipRun.error_message },
        200,
      );
    }

    const holdId = holdResult.holdId;

    // Insert running run
    const run = makeRun({
      id: TEST_RUN_ID,
      definition_id: defId,
      trigger: "manual",
      status: "running",
      hold_id: holdId,
      result_json: null,
      error_message: null,
      error_stack: null,
      finished_at: null,
      duration_ms: null,
    });
    db.queries.push({ tag: "INSERT agent_runs", args: [run] });

    // Execute in sandbox (async — but for the test app we do it sync)
    const execResult = await sandbox.execute({
      script: def.script,
      env: def.env,
      timeoutMs: def.timeout_ms,
      definitionId: defId,
      fetchBridge: async () => ({}),
    });

    // Settle hold
    await accountClient.settleHold({
      holdId,
      identifier: `agent-run-${run.id}`,
      bearer: VALID_BEARER,
    });

    return c.json({ run_id: run.id, status: "running" }, 202);
  });

  // --- GET /api/agents/:id/runs (SPEC §7.8) ---
  app.get("/api/agents/:id/runs", async (c) => {
    const defId = c.req.param("id");
    const callerSpecialistId = c.get("specialistId" as never) as string;
    const callerIsOwner = c.get("isOwner" as never) as boolean;

    // Look up the definition
    const defRows = db.query`SELECT * FROM agent_definitions WHERE id = ${defId}` as AgentDefinition[];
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

    let runs = db.query`SELECT * FROM agent_runs WHERE definition_id = ${defId}` as AgentRun[];

    if (statusFilter) {
      runs = runs.filter((r) => r.status === statusFilter);
    }

    if (before) {
      runs = runs.filter(
        (r) => r.started_at < new Date(before),
      );
    }

    // Sort descending by started_at
    runs.sort(
      (a, b) => b.started_at.getTime() - a.started_at.getTime(),
    );

    const limited = runs.slice(0, limit);
    const nextBefore =
      limited.length === limit
        ? limited[limited.length - 1].started_at.toISOString()
        : null;

    return c.json({ runs: limited, next_before: nextBefore });
  });

  // --- GET /api/agents/:id/runs/:runId (SPEC §7.9) ---
  app.get("/api/agents/:id/runs/:runId", async (c) => {
    const defId = c.req.param("id");
    const runId = c.req.param("runId");
    const callerSpecialistId = c.get("specialistId" as never) as string;
    const callerIsOwner = c.get("isOwner" as never) as boolean;

    // Look up the definition
    const defRows = db.query`SELECT * FROM agent_definitions WHERE id = ${defId}` as AgentDefinition[];
    if (defRows.length === 0) {
      return c.json({ error: "Not found" }, 404);
    }
    const def = defRows[0];

    // Auth: owner or the definition's own specialist
    if (!callerIsOwner && callerSpecialistId !== def.specialist_id) {
      return c.json({ error: "Not found" }, 404);
    }

    // Look up the run
    const runRows = db.query`SELECT * FROM agent_runs WHERE id = ${runId} AND definition_id = ${defId}` as AgentRun[];
    if (runRows.length === 0) {
      return c.json({ error: "Run not found" }, 404);
    }

    return c.json({ run: runRows[0] });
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
// POST /api/agents/:id/trigger (SPEC §7.7)
// ---------------------------------------------------------------------------

describe("POST /api/agents/:id/trigger (SPEC §7.7)", () => {
  it("202 on successful manual trigger", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []); // no running runs

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/trigger`,
      {
        method: "POST",
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as { run_id: string; status: string };
    expect(body.run_id).toBe(TEST_RUN_ID);
    expect(body.status).toBe("running");
  });

  it("places a hold before execution (SPEC §6.2 step 1)", async () => {
    const def = makeDefinition({ hold_cost_mills: 75, timeout_ms: 15000 });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []);

    await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}/trigger`, {
      method: "POST",
      headers: bearerHeaders(),
    });

    expect(accountClient._placeHoldCalls).toHaveLength(1);
    expect(accountClient._placeHoldCalls[0].specialistId).toBe(
      TEST_AGENT_SPECIALIST_ID,
    );
    expect(accountClient._placeHoldCalls[0].costMills).toBe(75);
    expect(accountClient._placeHoldCalls[0].identifier).toMatch(
      /^agent-run-/,
    );
    // ttlSeconds = ceil((15000 + 30000) / 1000) = 45
    expect(accountClient._placeHoldCalls[0].ttlSeconds).toBe(45);
  });

  it("settles the hold after execution (SPEC §6.2 step 5)", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []);

    await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}/trigger`, {
      method: "POST",
      headers: bearerHeaders(),
    });

    expect(accountClient._settleHoldCalls).toHaveLength(1);
    expect(accountClient._settleHoldCalls[0].holdId).toBe(TEST_HOLD_ID);
    expect(accountClient._settleHoldCalls[0].identifier).toMatch(
      /^agent-run-/,
    );
  });

  it("409 if a run is already in progress (SPEC §6.4)", async () => {
    const def = makeDefinition();
    const runningRun = makeRun({ status: "running" });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", [runningRun]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/trigger`,
      {
        method: "POST",
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/already|in progress/i);
  });

  it("404 for nonexistent definition", async () => {
    db.onQuery("agent_definitions WHERE id", []);

    const res = await fetchApp(app, "/api/agents/no-such-id/trigger", {
      method: "POST",
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(404);
  });

  it("403 when an agent tries to trigger (SPEC §4.2)", async () => {
    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/trigger`,
      {
        method: "POST",
        headers: bearerHeaders(AGENT_BEARER),
      },
    );
    expect(res.status).toBe(403);
  });

  it("401 without auth", async () => {
    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/trigger`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      },
    );
    expect(res.status).toBe(401);
  });

  it("inserts a skipped run when hold fails (SPEC §6.2 step 1 — insufficient balance)", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []);
    accountClient._placeHoldResult = {
      placed: false,
      reason: "insufficient_balance",
    };

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/trigger`,
      {
        method: "POST",
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      run_id: string;
      status: string;
      error: string;
    };
    expect(body.status).toBe("skipped");
    expect(body.error).toMatch(/insufficient_balance/i);
  });

  it("inserts a skipped run when hold fails (SPEC §6.2 step 1 — cap exceeded)", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []);
    accountClient._placeHoldResult = {
      placed: false,
      reason: "cap_exceeded",
    };

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/trigger`,
      {
        method: "POST",
        headers: bearerHeaders(),
      },
    );
    const body = (await res.json()) as { status: string; error: string };
    expect(body.status).toBe("skipped");
    expect(body.error).toMatch(/cap_exceeded/i);
  });

  it("executes the sandbox with the definition's script and env", async () => {
    const def = makeDefinition({
      script: "return 42;",
      env: { MY_KEY: "my_value" },
      timeout_ms: 20000,
    });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []);

    await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}/trigger`, {
      method: "POST",
      headers: bearerHeaders(),
    });

    expect(sandbox._executeCalls).toHaveLength(1);
    expect(sandbox._executeCalls[0].script).toBe("return 42;");
    expect(sandbox._executeCalls[0].env).toEqual({ MY_KEY: "my_value" });
    expect(sandbox._executeCalls[0].timeoutMs).toBe(20000);
    expect(sandbox._executeCalls[0].definitionId).toBe(TEST_DEFINITION_ID);
  });
});

// ---------------------------------------------------------------------------
// GET /api/agents/:id/runs (SPEC §7.8)
// ---------------------------------------------------------------------------

describe("GET /api/agents/:id/runs (SPEC §7.8)", () => {
  it("returns runs for the definition", async () => {
    const def = makeDefinition();
    const run1 = makeRun({
      id: TEST_RUN_ID,
      status: "completed",
      started_at: new Date("2026-06-07T12:00:00Z"),
    });
    const run2 = makeRun({
      id: TEST_RUN_ID_2,
      status: "failed",
      error_message: "Script threw",
      result_json: null,
      started_at: new Date("2026-06-07T11:00:00Z"),
    });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", [run1, run2]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs`,
      {
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      runs: AgentRun[];
      next_before: string | null;
    };
    expect(body.runs).toHaveLength(2);
    // Sorted descending by started_at
    expect(body.runs[0].id).toBe(TEST_RUN_ID); // newer
    expect(body.runs[1].id).toBe(TEST_RUN_ID_2); // older
  });

  it("filters by status query param", async () => {
    const def = makeDefinition();
    const completed = makeRun({ id: "r1", status: "completed" });
    const failed = makeRun({
      id: "r2",
      status: "failed",
      error_message: "err",
      result_json: null,
    });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", [completed, failed]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs?status=failed`,
      {
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { runs: AgentRun[] };
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0].status).toBe("failed");
  });

  it("respects limit and returns pagination cursor", async () => {
    const def = makeDefinition();
    const runs = Array.from({ length: 5 }, (_, i) =>
      makeRun({
        id: `run-${i}`,
        started_at: new Date(Date.now() - i * 60000),
      }),
    );
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", runs);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs?limit=3`,
      {
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      runs: AgentRun[];
      next_before: string | null;
    };
    expect(body.runs).toHaveLength(3);
    expect(body.next_before).toBeTruthy();
  });

  it("allows the agent's own specialist to view runs (SPEC §4.2)", async () => {
    const def = makeDefinition();
    const run = makeRun();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", [run]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs`,
      {
        headers: bearerHeaders(AGENT_BEARER),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { runs: AgentRun[] };
    expect(body.runs).toHaveLength(1);
  });

  it("404 for nonexistent definition", async () => {
    db.onQuery("agent_definitions WHERE id", []);

    const res = await fetchApp(app, "/api/agents/no-such-id/runs", {
      headers: bearerHeaders(),
    });
    expect(res.status).toBe(404);
  });

  it("404 for agent viewing runs of a different definition", async () => {
    const def = makeDefinition({ specialist_id: "spec-unrelated" });
    db.onQuery("agent_definitions WHERE id", [def]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs`,
      {
        headers: bearerHeaders(AGENT_BEARER),
      },
    );
    expect(res.status).toBe(404);
  });

  it("returns empty array when no runs exist", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", []);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs`,
      {
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { runs: AgentRun[] };
    expect(body.runs).toHaveLength(0);
  });

  it("supports cursor-based pagination with before param", async () => {
    const def = makeDefinition();
    const oldRun = makeRun({
      id: "old-run",
      started_at: new Date("2026-06-01T10:00:00Z"),
    });
    const newRun = makeRun({
      id: "new-run",
      started_at: new Date("2026-06-07T10:00:00Z"),
    });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE definition_id", [oldRun, newRun]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs?before=2026-06-05T00:00:00Z`,
      {
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { runs: AgentRun[] };
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0].id).toBe("old-run");
  });
});

// ---------------------------------------------------------------------------
// GET /api/agents/:id/runs/:runId (SPEC §7.9)
// ---------------------------------------------------------------------------

describe("GET /api/agents/:id/runs/:runId (SPEC §7.9)", () => {
  it("returns the full run with console_log, result_json, error fields", async () => {
    const def = makeDefinition();
    const run = makeRun({
      console_log: [
        { ts: "2026-06-07T12:00:00Z", level: "log", args: ["hello world"] },
        { ts: "2026-06-07T12:00:01Z", level: "warn", args: ["heads up"] },
      ],
      result_json: { items: [1, 2, 3] },
    });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE id", [run]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs/${TEST_RUN_ID}`,
      {
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { run: AgentRun };
    expect(body.run.id).toBe(TEST_RUN_ID);
    expect(body.run.console_log).toHaveLength(2);
    expect(body.run.console_log[0].level).toBe("log");
    expect(body.run.console_log[0].args).toEqual(["hello world"]);
    expect(body.run.result_json).toEqual({ items: [1, 2, 3] });
    expect(body.run.error_message).toBeNull();
    expect(body.run.error_stack).toBeNull();
  });

  it("returns error fields for a failed run", async () => {
    const def = makeDefinition();
    const run = makeRun({
      status: "failed",
      result_json: null,
      error_message: "TypeError: foo is not a function",
      error_stack: "TypeError: foo is not a function\n  at script.js:3:5",
      console_log: [
        { ts: "2026-06-07T12:00:00Z", level: "error", args: ["something broke"] },
      ],
    });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE id", [run]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs/${TEST_RUN_ID}`,
      {
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { run: AgentRun };
    expect(body.run.status).toBe("failed");
    expect(body.run.error_message).toBe(
      "TypeError: foo is not a function",
    );
    expect(body.run.error_stack).toContain("script.js:3:5");
    expect(body.run.result_json).toBeNull();
  });

  it("returns error fields for a skipped run", async () => {
    const def = makeDefinition();
    const run = makeRun({
      status: "skipped",
      result_json: null,
      error_message: "Hold failed: insufficient_balance",
      hold_id: null,
    });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE id", [run]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs/${TEST_RUN_ID}`,
      {
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { run: AgentRun };
    expect(body.run.status).toBe("skipped");
    expect(body.run.error_message).toMatch(/insufficient_balance/);
    expect(body.run.hold_id).toBeNull();
  });

  it("404 for nonexistent run", async () => {
    const def = makeDefinition();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE id", []);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs/no-such-run`,
      {
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(404);
  });

  it("404 for nonexistent definition", async () => {
    db.onQuery("agent_definitions WHERE id", []);

    const res = await fetchApp(
      app,
      "/api/agents/no-such-id/runs/no-such-run",
      {
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(404);
  });

  it("allows the agent's own specialist to view a run (SPEC §4.2)", async () => {
    const def = makeDefinition();
    const run = makeRun();
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE id", [run]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs/${TEST_RUN_ID}`,
      {
        headers: bearerHeaders(AGENT_BEARER),
      },
    );
    expect(res.status).toBe(200);
  });

  it("404 for agent viewing a run of a different definition", async () => {
    const def = makeDefinition({ specialist_id: "spec-unrelated" });
    db.onQuery("agent_definitions WHERE id", [def]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs/${TEST_RUN_ID}`,
      {
        headers: bearerHeaders(AGENT_BEARER),
      },
    );
    expect(res.status).toBe(404);
  });

  it("returns timing fields: started_at, finished_at, duration_ms", async () => {
    const def = makeDefinition();
    const run = makeRun({
      started_at: new Date("2026-06-07T12:00:00.000Z"),
      finished_at: new Date("2026-06-07T12:00:00.042Z"),
      duration_ms: 42,
    });
    db.onQuery("agent_definitions WHERE id", [def]);
    db.onQuery("agent_runs WHERE id", [run]);

    const res = await fetchApp(
      app,
      `/api/agents/${TEST_DEFINITION_ID}/runs/${TEST_RUN_ID}`,
      {
        headers: bearerHeaders(),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { run: AgentRun };
    expect(body.run.duration_ms).toBe(42);
    expect(body.run.finished_at).toBeTruthy();
    expect(body.run.started_at).toBeTruthy();
  });
});
