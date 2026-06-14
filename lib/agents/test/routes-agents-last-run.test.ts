/**
 * routes-agents-last-run.test.ts — SPEC §7.4 last_run inclusion.
 *
 * Drives the REAL createAgentRoutes factory (from src/routes/agents.ts) —
 * NOT the reimplemented test app in routes-agents.test.ts — to confirm that
 * GET /api/agents/:id returns a `last_run` summary in its response body.
 *
 * Mock strategy:
 *   - FakeSql from _auth-setup.ts: a callable tagged-template fake that
 *     matches query patterns and returns canned rows. The real route code
 *     runs; only the DB is replaced.
 *   - Auth: a thin Hono middleware that sets `eqAuth` (the context key read
 *     by `getAuth(c)` from eloquentsurfaces/auth) directly, bypassing the
 *     real key validator. This avoids pulling in the full Auth0 stack while
 *     still exercising the real route code.
 *
 * These tests are RED against current source (no `last_run` in the response)
 * and GREEN after the src fix adds the last_run query + field.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import { createAgentRoutes } from "../src/routes/agents.js";
import {
  createFakeSql,
  seedDefinitionLookup,
  fetchApp,
  bearer,
  OWNER_BEARER,
  TEST_OWNER_ID,
  TEST_AGENT_SPECIALIST_ID,
  TEST_DEFINITION_ID,
  type FakeSql,
} from "./_auth-setup.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const NOW = new Date("2026-06-07T12:00:00Z");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeDefRow() {
  return {
    id: TEST_DEFINITION_ID,
    specialist_id: TEST_AGENT_SPECIALIST_ID,
    name: "Test Agent",
    description: null,
    script: "return { ok: true };",
    cron_expression: "0 9 * * *",
    timezone: "UTC",
    timeout_ms: 30000,
    hold_cost_mills: 100,
    env: {},
    enabled_at: NOW,
    last_run_at: null,
    next_run_at: new Date("2026-06-08T09:00:00Z"),
    deleted_at: null,
    created_at: NOW,
    updated_at: NOW,
    // tenancy join column (the real route selects this)
    owner_specialist_id: TEST_OWNER_ID,
  };
}

function makeRunRow() {
  return {
    id: "run-uuid-last",
    status: "completed",
    started_at: NOW,
    finished_at: new Date(NOW.getTime() + 42),
    duration_ms: 42,
  };
}

/**
 * Build a minimal Hono app that:
 *   1. Sets the `eqAuth` context key (what getAuth(c) reads) so the route
 *      thinks the caller is an authenticated owner.
 *   2. Mounts the REAL createAgentRoutes under the same Hono instance.
 *
 * The fake AccountClient only needs a no-op touchLastUsed (not called by
 * this route) and createAgentSpecialist / disableSpecialist (not called
 * by GET :id). A minimal stub is sufficient.
 */
function buildApp(sql: FakeSql): Hono {
  const app = new Hono();

  // Fake auth middleware: inject a valid owner auth result into the context.
  app.use("/api/*", async (c, next) => {
    // The real route reads auth via getAuth(c) which reads c.get("eqAuth").
    c.set("eqAuth" as never, {
      specialistId: TEST_OWNER_ID,
      isOwner: true,
      isMaster: false,
      email: "owner@test.com",
    } as never);
    await next();
  });

  // Mount the REAL agent routes — this is the code under test.
  const fakeAccountClient = {
    touchLastUsed: () => {},
    createAgentSpecialist: async () => ({ specialist: { id: "spec-new" } }),
    disableSpecialist: async () => ({}),
    createHold: async () => ({}),
    settleHold: async () => ({}),
    releaseHold: async () => ({}),
  };

  app.route("/", createAgentRoutes({
    db: sql as unknown as import("postgres").Sql,
    accountClient: fakeAccountClient as unknown as import("eloquentsurfaces/auth").AccountClient,
  }));

  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("GET /api/agents/:id includes last_run summary (SPEC §7.4)", () => {
  let sql: FakeSql;
  let app: Hono;

  beforeEach(() => {
    sql = createFakeSql();
    // Seed the tenancy join query (agent_definitions + account.specialists).
    // The real route selects from agent_definitions with LEFT JOIN account.specialists.
    seedDefinitionLookup(sql, { def: makeDefRow(), ownerId: TEST_OWNER_ID });
    app = buildApp(sql);
  });

  it("returns last_run with shape { id, status, started_at, finished_at, duration_ms } when the agent has runs", async () => {
    // No running runs (for status computation).
    sql.onQuery("status = 'running'", []);
    // Most recent run (for last_run field).
    sql.onQuery("ORDER BY started_at DESC", [makeRunRow()]);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      headers: bearer(OWNER_BEARER),
    });

    expect(res.status).toBe(200);
    const body = await res.json() as {
      definition: Record<string, unknown>;
      status: string;
      last_run: Record<string, unknown> | null;
    };

    // Core shape must still be present.
    expect(body.definition).toBeDefined();
    expect(body.status).toBe("enabled");

    // last_run must be present and have the correct shape.
    expect(body.last_run).not.toBeNull();
    expect(body.last_run).toBeDefined();
    expect(body.last_run?.id).toBe("run-uuid-last");
    expect(body.last_run?.status).toBe("completed");
    expect(body.last_run?.duration_ms).toBe(42);
    // started_at and finished_at are serialized as ISO strings over JSON.
    expect(typeof body.last_run?.started_at).toBe("string");
    expect(typeof body.last_run?.finished_at).toBe("string");
  });

  it("returns last_run: null when the agent has no runs", async () => {
    // No running runs.
    sql.onQuery("status = 'running'", []);
    // No prior runs at all.
    sql.onQuery("ORDER BY started_at DESC", []);

    const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
      headers: bearer(OWNER_BEARER),
    });

    expect(res.status).toBe(200);
    const body = await res.json() as {
      definition: Record<string, unknown>;
      status: string;
      last_run: Record<string, unknown> | null;
    };

    expect(body.definition).toBeDefined();
    // last_run must be present but null.
    expect(Object.prototype.hasOwnProperty.call(body, "last_run")).toBe(true);
    expect(body.last_run).toBeNull();
  });
});
