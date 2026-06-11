/**
 * auth-bearer.test.ts — SPEC §7 bearer-key validation through the real app.
 *
 * Covers:
 *   - happy path: owner/agent/service keys authenticate and reach read routes
 *   - master key short-circuits DB
 *   - service keys (specialist_id IS NULL) validate — LEFT JOIN fix [§9 change 1]
 *   - collapsed 401 bodies, no reason leakage [§9 change 2]
 *   - non-eqk- tokens rejected without DB query [§9 change 3]
 *   - onValidKey → accountClient.touchLastUsed(keyHash) [§7.2]
 *   - no touch when AccountClient absent
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { hashKey } from "eloquentsurfaces/auth";
import { createLookupApp, type AppDeps } from "../src/app.js";
import { createMemoryKeyStore } from "./_memory-store.js";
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

describe("bearer-key validation on /api/* (SPEC §7)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(() => {
    h = buildAuthDeps();
    seedStandardKeys(h.sql);
    app = createLookupApp({
      ...h.deps,
      store: createMemoryKeyStore(),
    } as unknown as AppDeps);
  });

  it("owner bearer authenticates and reaches read routes (200)", async () => {
    const res = await fetchApp(app, "/api/lookup", {
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.keys).toBeDefined();
  });

  it("agent bearer authenticates and reaches read routes (200)", async () => {
    const res = await fetchApp(app, "/api/lookup", {
      headers: bearer(AGENT_BEARER),
    });
    expect(res.status).toBe(200);
  });

  it("service keys (specialist_id IS NULL) validate — 200 on read routes", async () => {
    // Pre-adoption the INNER JOIN dropped this row → 401. Now LEFT JOIN → 200.
    const res = await fetchApp(app, "/api/lookup", {
      headers: bearer(SERVICE_BEARER),
    });
    expect(res.status).toBe(200);
  });

  it("master key passes without touching account.api_keys DB", async () => {
    const res = await fetchApp(app, "/api/lookup", {
      headers: bearer(MASTER_KEY),
    });
    expect(res.status).toBe(200);
    const keyLookups = h.sql.calls.filter((c) => c.text.includes("api_keys"));
    expect(keyLookups).toHaveLength(0);
  });

  it("missing Authorization header → 401 {\"error\":\"Authentication required\"}", async () => {
    const res = await fetchApp(app, "/api/lookup");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("unknown eqk- token → 401 {\"error\":\"Invalid or revoked API key\"}", async () => {
    const res = await fetchApp(app, "/api/lookup", {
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
    const freshApp = createLookupApp({
      ...fresh.deps,
      store: createMemoryKeyStore(),
    } as unknown as AppDeps);

    for (const token of [
      "eqk-revoked",
      "eqk-expired",
      "eqk-disabled",
      "eqk-owner-dead",
    ]) {
      const res = await fetchApp(freshApp, "/api/lookup", {
        headers: bearer(token),
      });
      expect(res.status, token).toBe(401);
      expect(await res.json(), token).toEqual({
        error: "Invalid or revoked API key",
      });
    }
  });

  it("non-eqk- bearer is rejected without any DB query", async () => {
    const res = await fetchApp(app, "/api/lookup", {
      headers: bearer("sk-not-a-platform-key"),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid or revoked API key" });
    expect(h.sql.calls).toHaveLength(0);
  });

  it("empty bearer token → 401 Authentication required", async () => {
    const res = await fetchApp(app, "/api/lookup", {
      headers: { Authorization: "Bearer " },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("successful validation fires accountClient.touchLastUsed with the key hash", async () => {
    await fetchApp(app, "/api/lookup", { headers: bearer(OWNER_BEARER) });
    expect(h.accountClient.touchCalls).toContain(hashKey(OWNER_BEARER));
  });

  it("failed validation does not fire touchLastUsed", async () => {
    await fetchApp(app, "/api/lookup", { headers: bearer("eqk-unknown") });
    expect(h.accountClient.touchCalls).toHaveLength(0);
  });

  it("no touch when AccountClient is absent (env vars not set)", async () => {
    // Build app with no accountClient / accountBaseUrl / accountApiKey
    const noClient = buildAuthDeps({
      accountClient: undefined,
      accountBaseUrl: undefined,
      accountApiKey: undefined,
    });
    seedStandardKeys(noClient.sql);
    const noClientApp = createLookupApp({
      ...noClient.deps,
      store: createMemoryKeyStore(),
    } as unknown as AppDeps);
    // Should not throw; just omits the touch
    const res = await fetchApp(noClientApp, "/api/lookup", {
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(200);
    expect(noClient.accountClient.touchCalls).toHaveLength(0);
  });
});
