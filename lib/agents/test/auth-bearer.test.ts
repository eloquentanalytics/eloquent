/**
 * auth-bearer.test.ts — SPEC §4.1–§4.3 through the REAL app factory.
 *
 * Bearer-key validation and the eqAuth context on /api/*:
 *   - happy path: owner key authenticates and authorizes owner routes
 *   - agent key authenticates but fails owner checks (403, not 401)
 *   - service keys (specialist_id IS NULL) validate        [§4.9 change 1]
 *   - the two collapsed 401 bodies, no reason leakage      [§4.9 change 2]
 *   - non-eqk- tokens rejected with zero DB queries        [§4.9 change 3]
 *   - master key short-circuits the DB; isOwner at routes
 *   - isMaster set for master key                          [§4.9 change 5]
 *   - onValidKey → accountClient.touchLastUsed(keyHash)    [§4.3]
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { hashKey } from "eloquentsurfaces/auth";
import { createAgentsApp, type AppDeps } from "../src/app.js";
import {
  buildAuthDeps,
  seedStandardKeys,
  seedKeys,
  keyRow,
  fetchApp,
  bearer,
  MASTER_KEY,
  OWNER_BEARER,
  AGENT_BEARER,
  SERVICE_BEARER,
  type AuthTestHarness,
} from "./_auth-setup.js";

describe("bearer-key validation on /api/* (SPEC §4.1–§4.3)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(async () => {
    h = await buildAuthDeps();
    seedStandardKeys(h.sql);
    // Seed a valid agent definition so the routes have something to return
    h.sql.onQuery("agent_definitions", []);
    app = createAgentsApp(h.deps as unknown as AppDeps);
  });

  it("owner bearer authenticates and reaches owner-only routes", async () => {
    const res = await fetchApp(app, "/api/agents", {
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty("definitions");
  });

  it("agent bearer authenticates but fails owner checks with 403", async () => {
    const res = await fetchApp(app, "/api/agents", {
      headers: bearer(AGENT_BEARER),
    });
    expect(res.status).toBe(403);
  });

  it("service keys (specialist_id IS NULL) validate — 403 not 401 on owner routes", async () => {
    // Pre-adoption the INNER JOIN dropped the row and this was a 401.
    const res = await fetchApp(app, "/api/agents", {
      headers: bearer(SERVICE_BEARER),
    });
    expect(res.status).toBe(403);
  });

  it("master key passes owner checks without touching account.api_keys", async () => {
    const res = await fetchApp(app, "/api/agents", {
      headers: bearer(MASTER_KEY),
    });
    expect(res.status).toBe(200);
    const keyLookups = h.sql.calls.filter((c) => c.text.includes("api_keys"));
    expect(keyLookups).toHaveLength(0);
  });

  it("missing Authorization header → 401 {\"error\":\"Authentication required\"}", async () => {
    const res = await fetchApp(app, "/api/agents");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("unknown eqk- token → 401 {\"error\":\"Invalid or revoked API key\"}", async () => {
    const res = await fetchApp(app, "/api/agents", {
      headers: bearer("eqk-unknown-token"),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid or revoked API key" });
  });

  it("revoked, expired, and disabled keys collapse to the same 401 body", async () => {
    const past = new Date("2020-01-01T00:00:00Z");
    const fresh = await buildAuthDeps();
    seedKeys(fresh.sql, {
      "eqk-revoked": keyRow({ revoked_at: past }),
      "eqk-expired": keyRow({ expires_at: past }),
      "eqk-disabled": keyRow({ specialist_disabled_at: past }),
      "eqk-owner-dead": keyRow({
        specialist_id: "spec-agent-9",
        owner_id: "spec-owner-9",
        owner_disabled_at: past,
      }),
    });
    const freshApp = createAgentsApp(fresh.deps as unknown as AppDeps);

    for (const token of [
      "eqk-revoked",
      "eqk-expired",
      "eqk-disabled",
      "eqk-owner-dead",
    ]) {
      const res = await fetchApp(freshApp, "/api/agents", {
        headers: bearer(token),
      });
      expect(res.status, token).toBe(401);
      expect(await res.json(), token).toEqual({
        error: "Invalid or revoked API key",
      });
    }
  });

  it("non-eqk- bearer is rejected without any DB query", async () => {
    const res = await fetchApp(app, "/api/agents", {
      headers: bearer("sk-not-a-platform-key"),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid or revoked API key" });
    expect(h.sql.calls).toHaveLength(0);
  });

  it("empty bearer token → 401 Authentication required", async () => {
    const res = await fetchApp(app, "/api/agents", {
      headers: { Authorization: "Bearer " },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("successful validation fires accountClient.touchLastUsed with the key hash", async () => {
    await fetchApp(app, "/api/agents", { headers: bearer(OWNER_BEARER) });
    expect(h.accountClient.touchCalls).toContain(hashKey(OWNER_BEARER));
  });

  it("failed validation does not fire touchLastUsed", async () => {
    await fetchApp(app, "/api/agents", { headers: bearer("eqk-unknown") });
    expect(h.accountClient.touchCalls).toHaveLength(0);
  });
});
