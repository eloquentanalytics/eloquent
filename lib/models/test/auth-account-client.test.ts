/**
 * auth-account-client.test.ts — SPEC §7.2 / §7.5 call sites on the
 * shared AccountClient (auth.md §6), through the REAL app factory.
 *
 *   - POST /api/workers calls createAgentSpecialist({ownerId, label})
 *     and reads specialist.id from account's response
 *   - AccountClientError (incl. the synchronous missing-internal-secret
 *     refusal) → 502 {"error":"account service unavailable"}
 *   - DELETE /api/workers/:id calls disableSpecialist(<specialist_id>)
 *   - disable failure → 502
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { AccountClientError } from "eloquentsurfaces/auth";
import { createModelsApp, type AppDeps } from "../src/app.js";
import { makeWorker } from "./_setup.js";
import {
  buildAuthDeps,
  seedStandardKeys,
  fetchApp,
  bearer,
  OWNER_BEARER,
  TEST_OWNER_ID,
  TEST_WORKER_SPECIALIST_ID,
  type AuthTestHarness,
} from "./_auth-setup.js";

const CREATE_BODY = JSON.stringify({
  name: "OpenRouter Worker",
  provider: "openrouter",
  model_patterns: ["claude-*", "gpt-*"],
  capacity: 5,
});

describe("worker provisioning via the shared AccountClient (SPEC §7.2)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(async () => {
    h = await buildAuthDeps();
    seedStandardKeys(h.sql);
    h.sql.onQuery("INSERT", [
      makeWorker({
        specialist_id: TEST_WORKER_SPECIALIST_ID,
        name: "OpenRouter Worker",
      }),
    ]);
    app = createModelsApp(h.deps as unknown as AppDeps);
  });

  it("creates the worker through createAgentSpecialist({ownerId, label})", async () => {
    const res = await fetchApp(app, "/api/workers", {
      method: "POST",
      headers: bearer(OWNER_BEARER),
      body: CREATE_BODY,
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.specialist_id).toBe(TEST_WORKER_SPECIALIST_ID);
    expect(body.name).toBe("OpenRouter Worker");

    expect(h.accountClient.createAgentCalls).toHaveLength(1);
    expect(h.accountClient.createAgentCalls[0]).toMatchObject({
      ownerId: TEST_OWNER_ID,
      label: "OpenRouter Worker",
    });
  });

  it("AccountClientError on provision → 502, nothing inserted", async () => {
    h.accountClient.createAgentError = new AccountClientError(
      0,
      "internal secret not configured",
    );
    const res = await fetchApp(app, "/api/workers", {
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

describe("worker decommission via the shared AccountClient (SPEC §7.5)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(async () => {
    h = await buildAuthDeps();
    seedStandardKeys(h.sql);
    h.sql.onQuery("workers", [
      makeWorker({ specialist_id: TEST_WORKER_SPECIALIST_ID }),
    ]);
    app = createModelsApp(h.deps as unknown as AppDeps);
  });

  it("disables the worker specialist through disableSpecialist(<id>)", async () => {
    const res = await fetchApp(app, "/api/workers/worker-uuid-1", {
      method: "DELETE",
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(204);
    expect(h.accountClient.disableCalls).toHaveLength(1);
    expect(h.accountClient.disableCalls[0].id).toBe(
      TEST_WORKER_SPECIALIST_ID,
    );
  });

  it("AccountClientError on disable → 502", async () => {
    h.accountClient.disableError = new AccountClientError(
      503,
      "account unavailable",
    );
    const res = await fetchApp(app, "/api/workers/worker-uuid-1", {
      method: "DELETE",
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "account service unavailable" });
  });
});
