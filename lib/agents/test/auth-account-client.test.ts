/**
 * auth-account-client.test.ts — SPEC §4.5 / §7.2 / §7.6 call sites on the
 * shared AccountClient (auth.md §6), through the REAL app factory.
 *
 *   - POST /api/agents calls createAgentSpecialist({ownerId, label})
 *     and reads specialist.id from account's response
 *   - AccountClientError (incl. the synchronous missing-internal-secret
 *     refusal) → 502 {"error":"account service unavailable"}
 *   - DELETE /api/agents/:id calls disableSpecialist(<specialist_id>)
 *   - disable failure → 502
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { AccountClientError } from "eloquentsurfaces/auth";
import { createAgentsApp, type AppDeps } from "../src/app.js";
import {
  buildAuthDeps,
  seedStandardKeys,
  fetchApp,
  bearer,
  OWNER_BEARER,
  TEST_OWNER_ID,
  TEST_AGENT_SPECIALIST_ID,
  TEST_NEW_AGENT_SPECIALIST_ID,
  type AuthTestHarness,
} from "./_auth-setup.js";

const CREATE_BODY = JSON.stringify({
  name: "Test Agent",
  script: "return { ok: true };",
  cron_expression: "0 9 * * *",
});

const TEST_DEF_ID = "def-test-1";

describe("agent creation via the shared AccountClient (SPEC §4.5 / §7.2)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(async () => {
    h = await buildAuthDeps();
    seedStandardKeys(h.sql);
    // Seed: INSERT returns the new definition row
    h.sql.onQuery("INSERT", [
      {
        id: TEST_DEF_ID,
        specialist_id: TEST_NEW_AGENT_SPECIALIST_ID,
        name: "Test Agent",
        description: null,
        script: "return { ok: true };",
        cron_expression: "0 9 * * *",
        timezone: "UTC",
        timeout_ms: 30000,
        hold_cost_mills: 100,
        env: "{}",
        enabled_at: null,
        last_run_at: null,
        next_run_at: null,
        deleted_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      },
    ]);
    app = createAgentsApp(h.deps as unknown as AppDeps);
  });

  it("creates the agent through createAgentSpecialist({ownerId, label})", async () => {
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearer(OWNER_BEARER),
      body: CREATE_BODY,
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.definition.specialist_id).toBe(TEST_NEW_AGENT_SPECIALIST_ID);

    expect(h.accountClient.createAgentCalls).toHaveLength(1);
    expect(h.accountClient.createAgentCalls[0]).toMatchObject({
      ownerId: TEST_OWNER_ID,
      label: "Test Agent",
    });
  });

  it("AccountClientError on provision → 502, nothing inserted", async () => {
    h.accountClient.createAgentError = new AccountClientError(
      0,
      "internal secret not configured",
    );
    const res = await fetchApp(app, "/api/agents", {
      method: "POST",
      headers: bearer(OWNER_BEARER),
      body: CREATE_BODY,
    });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "account service unavailable" });
    const inserts = h.sql.calls.filter((c) => c.text.includes("INSERT"));
    expect(inserts).toHaveLength(0);
  });
});

describe("agent deletion via the shared AccountClient (SPEC §4.5 / §7.6)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(async () => {
    h = await buildAuthDeps();
    seedStandardKeys(h.sql);
    // Seed: definition lookup returns a row
    h.sql.onQuery("agent_definitions", [
      {
        id: TEST_DEF_ID,
        specialist_id: TEST_AGENT_SPECIALIST_ID,
        name: "Test Agent",
        deleted_at: null,
        enabled_at: null,
      },
    ]);
    // Seed: running check returns empty
    h.sql.onQuery("agent_runs", []);
    app = createAgentsApp(h.deps as unknown as AppDeps);
  });

  it("disables the agent specialist through disableSpecialist(<id>)", async () => {
    const res = await fetchApp(app, `/api/agents/${TEST_DEF_ID}`, {
      method: "DELETE",
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(204);
    expect(h.accountClient.disableCalls).toHaveLength(1);
    expect(h.accountClient.disableCalls[0].id).toBe(TEST_AGENT_SPECIALIST_ID);
  });

  it("AccountClientError on disable → 502", async () => {
    h.accountClient.disableError = new AccountClientError(
      503,
      "account unavailable",
    );
    const res = await fetchApp(app, `/api/agents/${TEST_DEF_ID}`, {
      method: "DELETE",
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "account service unavailable" });
  });
});
