/**
 * auth-bearer.test.ts — SPEC §8.1–§8.3 through the REAL app factory.
 *
 * Bearer-key validation and the eqAuth context on /api/*:
 *   - happy path: owner key authenticates and reaches read routes (200)
 *   - service keys (specialist_id IS NULL) validate          [§8.3 change 1]
 *   - auth failure bodies collapsed: revoked/expired/disabled [§8.3 change 2]
 *   - non-eqk- tokens rejected without DB queries             [§8.3 change 3]
 *   - master key short-circuits the DB
 *   - onValidKey → accountClient.touchLastUsed(keyHash)
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { hashKey } from "eloquentsurfaces/auth";
import { createListApp, type AppDeps } from "../src/app.js";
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

describe("bearer-key validation on /api/* (SPEC §8.1–§8.3)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(() => {
    h = buildAuthDeps();
    seedStandardKeys(h.sql);
    app = createListApp(h.deps as unknown as AppDeps);
  });

  it("owner bearer authenticates and reaches read routes (200)", async () => {
    const res = await fetchApp(app, "/api/list", {
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty("lists");
  });

  it("agent bearer authenticates and reaches read routes (200)", async () => {
    const res = await fetchApp(app, "/api/list", {
      headers: bearer(AGENT_BEARER),
    });
    expect(res.status).toBe(200);
  });

  it("service keys (specialist_id IS NULL) validate — reach read routes", async () => {
    // Pre-adoption the INNER JOIN dropped the row and this was a 401.
    // Post-adoption the LEFT JOIN passes it; the key is not master so
    // write routes return 403, but read routes return 200.
    const res = await fetchApp(app, "/api/list", {
      headers: bearer(SERVICE_BEARER),
    });
    expect(res.status).toBe(200);
  });

  it("service key on a write route → 403 not 401", async () => {
    // The INNER JOIN bug returned 401; now we get past auth (200) at read
    // but 403 at master-required write gate.
    const res = await fetchApp(app, "/api/list", {
      method: "POST",
      headers: bearer(SERVICE_BEARER),
      body: JSON.stringify({
        slug: "test",
        title: "Test",
        definition: "d",
        discovery: "d",
        dedup: "d",
        removal: "d",
      }),
    });
    expect(res.status).toBe(403);
  });

  it("master key passes write gate without touching account.api_keys", async () => {
    const res = await fetchApp(app, "/api/list", {
      method: "POST",
      headers: bearer(MASTER_KEY),
      body: JSON.stringify({
        slug: "test-list",
        title: "Test List",
        definition: "A test list.",
        discovery: "Find test items.",
        dedup: "Same label = duplicate.",
        removal: "Remove if gone.",
      }),
    });
    expect(res.status).toBe(201);
    const keyLookups = h.sql.calls.filter((c) => c.text.includes("api_keys"));
    expect(keyLookups).toHaveLength(0);
  });

  it("missing Authorization header → 401 {\"error\":\"Authentication required\"}", async () => {
    const res = await fetchApp(app, "/api/list");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("unknown eqk- token → 401 {\"error\":\"Invalid or revoked API key\"}", async () => {
    const res = await fetchApp(app, "/api/list", {
      headers: bearer("eqk-unknown-token"),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid or revoked API key" });
  });

  it("revoked, expired, and disabled keys collapse to the same 401 body", async () => {
    const past = new Date("2020-01-01T00:00:00Z");
    const fresh = buildAuthDeps();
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
    const freshApp = createListApp(fresh.deps as unknown as AppDeps);

    for (const token of [
      "eqk-revoked",
      "eqk-expired",
      "eqk-disabled",
      "eqk-owner-dead",
    ]) {
      const res = await fetchApp(freshApp, "/api/list", {
        headers: bearer(token),
      });
      expect(res.status, token).toBe(401);
      expect(await res.json(), token).toEqual({
        error: "Invalid or revoked API key",
      });
    }
  });

  it("non-eqk- bearer is rejected without any DB query", async () => {
    const res = await fetchApp(app, "/api/list", {
      headers: bearer("sk-not-a-platform-key"),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid or revoked API key" });
    expect(h.sql.calls).toHaveLength(0);
  });

  it("empty bearer token → 401 Authentication required", async () => {
    const res = await fetchApp(app, "/api/list", {
      headers: { Authorization: "Bearer " },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("successful validation fires accountClient.touchLastUsed with the key hash", async () => {
    await fetchApp(app, "/api/list", { headers: bearer(OWNER_BEARER) });
    expect(h.accountClient.touchCalls).toContain(hashKey(OWNER_BEARER));
  });

  it("failed validation does not fire touchLastUsed", async () => {
    await fetchApp(app, "/api/list", { headers: bearer("eqk-unknown") });
    expect(h.accountClient.touchCalls).toHaveLength(0);
  });
});
