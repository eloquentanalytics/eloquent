/**
 * routes-cross-tenant.test.ts — SPEC §4.2 tenancy check on per-agent routes.
 *
 * Drives the REAL app factory (createAgentsApp) through the real bearer
 * auth middleware. Proves the cross-tenant auth bypass is closed: an
 * authenticated owner from a *different* account cannot read, update,
 * delete, or trigger an agent it does not own, on any of the six per-agent
 * routes. Each route also keeps the owning account working and lets the
 * master key through (§4.2 master bypass).
 *
 *   GET    /api/agents/:id            detail   §7.4
 *   PATCH  /api/agents/:id            update   §7.5
 *   DELETE /api/agents/:id            delete   §7.6
 *   POST   /api/agents/:id/trigger    trigger  §7.7
 *   GET    /api/agents/:id/runs       history  §7.8
 *   GET    /api/agents/:id/runs/:rid  detail   §7.9
 *
 * The agent under test is owned by TEST_OWNER_ID (the OWNER_BEARER account).
 * OTHER_OWNER_BEARER is a valid owner key for a different account
 * (OTHER_OWNER_ID) that owns no agents here.
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { createAgentsApp, type AppDeps } from "../src/app.js";
import {
  buildAuthDeps,
  seedCrossTenantKeys,
  seedDefinitionLookup,
  fetchApp,
  bearer,
  MASTER_KEY,
  OWNER_BEARER,
  OTHER_OWNER_BEARER,
  TEST_OWNER_ID,
  TEST_AGENT_SPECIALIST_ID,
  TEST_DEFINITION_ID,
  TEST_RUN_ID,
  type AuthTestHarness,
} from "./_auth-setup.js";

const NOW = new Date("2026-06-07T12:00:00Z");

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

function makeRunRow() {
  return {
    id: TEST_RUN_ID,
    definition_id: TEST_DEFINITION_ID,
    trigger: "manual",
    status: "completed",
    hold_id: "hold-1",
    console_log: [],
    result_json: { ok: true },
    error_message: null,
    error_stack: null,
    started_at: NOW,
    finished_at: new Date(NOW.getTime() + 42),
    duration_ms: 42,
  };
}

describe("cross-tenant tenancy check on per-agent routes (SPEC §4.2)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(async () => {
    h = await buildAuthDeps();
    seedCrossTenantKeys(h.sql);
    seedDefinitionLookup(h.sql, {
      def: makeDefRow(),
      ownerId: TEST_OWNER_ID,
    });
    // No running runs; run-history / run-detail rows when the definition resolves.
    h.sql.onQuery("status = 'running'", []);
    h.sql.onQuery("FROM agent_runs", (values) =>
      values.includes(TEST_DEFINITION_ID) ? [makeRunRow()] : [],
    );
    app = createAgentsApp(h.deps as unknown as AppDeps);
  });

  // -------------------------------------------------------------------------
  // GET /api/agents/:id — detail (§7.4)
  // -------------------------------------------------------------------------
  describe("GET /api/agents/:id", () => {
    it("owning account reads the agent (200)", async () => {
      const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
        headers: bearer(OWNER_BEARER),
      });
      expect(res.status).toBe(200);
    });

    it("cross-tenant owner gets 404, not the agent", async () => {
      const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
        headers: bearer(OTHER_OWNER_BEARER),
      });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body).not.toHaveProperty("definition");
    });

    it("master key reads any agent regardless of owner (200)", async () => {
      const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
        headers: bearer(MASTER_KEY),
      });
      expect(res.status).toBe(200);
    });
  });

  // -------------------------------------------------------------------------
  // PATCH /api/agents/:id — update (§7.5)
  // -------------------------------------------------------------------------
  describe("PATCH /api/agents/:id", () => {
    it("owning account updates the agent (200)", async () => {
      const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
        method: "PATCH",
        headers: bearer(OWNER_BEARER),
        body: JSON.stringify({ name: "renamed" }),
      });
      expect(res.status).toBe(200);
    });

    it("cross-tenant owner gets 404 and no UPDATE runs", async () => {
      const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
        method: "PATCH",
        headers: bearer(OTHER_OWNER_BEARER),
        body: JSON.stringify({ name: "hijacked" }),
      });
      expect(res.status).toBe(404);
      const updates = h.sql.calls.filter((c) =>
        c.text.includes("UPDATE agent_definitions SET"),
      );
      expect(updates).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // DELETE /api/agents/:id — delete (§7.6)
  // -------------------------------------------------------------------------
  describe("DELETE /api/agents/:id", () => {
    it("owning account deletes the agent (204)", async () => {
      const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
        method: "DELETE",
        headers: bearer(OWNER_BEARER),
      });
      expect(res.status).toBe(204);
    });

    it("cross-tenant owner gets 404 and never disables the specialist", async () => {
      const res = await fetchApp(app, `/api/agents/${TEST_DEFINITION_ID}`, {
        method: "DELETE",
        headers: bearer(OTHER_OWNER_BEARER),
      });
      expect(res.status).toBe(404);
      expect(h.accountClient.disableCalls).toHaveLength(0);
      // The soft-delete UPDATE must never run (the lookup SELECT also
      // mentions deleted_at, so match the SET specifically).
      const deletes = h.sql.calls.filter((c) =>
        c.text.includes("SET") && c.text.includes("deleted_at ="),
      );
      expect(deletes).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // POST /api/agents/:id/trigger — trigger (§7.7)
  // -------------------------------------------------------------------------
  describe("POST /api/agents/:id/trigger", () => {
    it("owning account triggers a run (202)", async () => {
      h.sql.onQuery("gen_random_uuid", [{ id: "run-new-1" }]);
      const res = await fetchApp(
        app,
        `/api/agents/${TEST_DEFINITION_ID}/trigger`,
        { method: "POST", headers: bearer(OWNER_BEARER) },
      );
      expect(res.status).toBe(202);
    });

    it("cross-tenant owner gets 404 and never places a hold", async () => {
      const res = await fetchApp(
        app,
        `/api/agents/${TEST_DEFINITION_ID}/trigger`,
        { method: "POST", headers: bearer(OTHER_OWNER_BEARER) },
      );
      expect(res.status).toBe(404);
      expect(h.accountClient.createHoldCalls).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // GET /api/agents/:id/runs — history (§7.8)
  // -------------------------------------------------------------------------
  describe("GET /api/agents/:id/runs", () => {
    it("owning account lists runs (200)", async () => {
      const res = await fetchApp(
        app,
        `/api/agents/${TEST_DEFINITION_ID}/runs`,
        { headers: bearer(OWNER_BEARER) },
      );
      expect(res.status).toBe(200);
    });

    it("cross-tenant owner gets 404 and no runs leak", async () => {
      const res = await fetchApp(
        app,
        `/api/agents/${TEST_DEFINITION_ID}/runs`,
        { headers: bearer(OTHER_OWNER_BEARER) },
      );
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body).not.toHaveProperty("runs");
    });
  });

  // -------------------------------------------------------------------------
  // GET /api/agents/:id/runs/:runId — run detail (§7.9)
  // -------------------------------------------------------------------------
  describe("GET /api/agents/:id/runs/:runId", () => {
    it("owning account reads a run (200)", async () => {
      const res = await fetchApp(
        app,
        `/api/agents/${TEST_DEFINITION_ID}/runs/${TEST_RUN_ID}`,
        { headers: bearer(OWNER_BEARER) },
      );
      expect(res.status).toBe(200);
    });

    it("cross-tenant owner gets 404", async () => {
      const res = await fetchApp(
        app,
        `/api/agents/${TEST_DEFINITION_ID}/runs/${TEST_RUN_ID}`,
        { headers: bearer(OTHER_OWNER_BEARER) },
      );
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body).not.toHaveProperty("run");
    });
  });
});
