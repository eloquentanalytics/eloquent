/**
 * auth-module-bearer.test.ts — SPEC §1.1–§1.2 through the REAL wiring.
 *
 * Bearer-key validation + the eqAuth context that polls routes read via
 * getAuth(c). Drives createPollsAuth's requireAuth/optionalAuth on a tiny
 * Hono app with representative routes.
 *
 *   - owner / agent / service keys validate (service keys NEW, §4 change 1)
 *   - the two collapsed 401 bodies, no reason leakage (NEW, §4 change 2)
 *   - non-eqk- tokens rejected with zero DB queries (NEW, §4 change 3)
 *   - sealed ep_session cookie authenticates API routes; Bearer beats cookie
 *   - optionalAuth proceeds unauthenticated with no eqAuth
 *   - onValidKey → accountClient.touchLastUsed(keyHash) (§1.5)
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import { hashKey, getAuth, sealSession } from "eloquentsurfaces/auth";
import { createPollsAuth, type PollsAuthDeps } from "../../src/lib/auth-module.js";
import {
  buildAuthDeps,
  seedStandardKeys,
  seedKeys,
  keyRow,
  fetchApp,
  bearer,
  OWNER_BEARER,
  AGENT_BEARER,
  SERVICE_BEARER,
  TEST_OWNER_ID,
  TEST_AGENT_SPECIALIST_ID,
  TEST_AUTH0_SECRET,
  OWNER_EMAIL,
  type AuthTestHarness,
} from "./_auth-module-setup.js";

/** Build an app exposing the auth context for assertions. */
function appWith(h: AuthTestHarness): Hono {
  const auth = createPollsAuth(h.deps as unknown as PollsAuthDeps);
  const app = new Hono();
  // Required-auth route: echoes the resolved principal.
  app.get("/api/whoami", auth.requireAuth, (c) => {
    const a = getAuth(c);
    return c.json({
      specialistId: a?.specialistId ?? null,
      email: a?.email ?? null,
      isOwner: a?.isOwner ?? false,
      isMaster: a?.isMaster ?? false,
      method: a?.method ?? null,
    });
  });
  // Optional-auth route: 200 whether or not authenticated.
  app.get("/api/maybe", auth.optionalAuth, (c) => {
    const a = getAuth(c);
    return c.json({ authenticated: !!a, specialistId: a?.specialistId ?? null });
  });
  return app;
}

describe("bearer-key validation + eqAuth (SPEC §1.1–§1.2)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(async () => {
    h = await buildAuthDeps();
    seedStandardKeys(h.sql);
    app = appWith(h);
  });

  it("owner bearer authenticates; getAuth exposes specialistId + isOwner", async () => {
    const res = await fetchApp(app, "/api/whoami", { headers: bearer(OWNER_BEARER) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      specialistId: TEST_OWNER_ID,
      isOwner: true,
      isMaster: false,
      method: "bearer",
    });
  });

  it("agent bearer authenticates as a non-owner specialist", async () => {
    const res = await fetchApp(app, "/api/whoami", { headers: bearer(AGENT_BEARER) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.specialistId).toBe(TEST_AGENT_SPECIALIST_ID);
    expect(body.isOwner).toBe(false);
  });

  it("service keys (specialist_id IS NULL) validate — 200 with null specialistId (NEW)", async () => {
    const res = await fetchApp(app, "/api/whoami", { headers: bearer(SERVICE_BEARER) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.specialistId).toBeNull();
  });

  it("missing Authorization → 401 {\"error\":\"Authentication required\"}", async () => {
    const res = await fetchApp(app, "/api/whoami");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("empty bearer token → 401 Authentication required", async () => {
    const res = await fetchApp(app, "/api/whoami", { headers: { Authorization: "Bearer " } });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("unknown eqk- token → 401 {\"error\":\"Invalid or revoked API key\"}", async () => {
    const res = await fetchApp(app, "/api/whoami", { headers: bearer("eqk-unknown-token") });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid or revoked API key" });
  });

  it("revoked, expired, and disabled keys collapse to the same 401 body (NEW)", async () => {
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
    const freshApp = appWith(fresh);
    for (const token of ["eqk-revoked", "eqk-expired", "eqk-disabled", "eqk-owner-dead"]) {
      const res = await fetchApp(freshApp, "/api/whoami", { headers: bearer(token) });
      expect(res.status, token).toBe(401);
      expect(await res.json(), token).toEqual({ error: "Invalid or revoked API key" });
    }
  });

  it("non-eqk- bearer is rejected without any DB query (NEW)", async () => {
    const res = await fetchApp(app, "/api/whoami", { headers: bearer("sk-not-a-platform-key") });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid or revoked API key" });
    expect(h.sql.calls).toHaveLength(0);
  });

  it("a sealed ep_session cookie authenticates API routes (method session)", async () => {
    const sealed = await sealSession(
      { specialistId: TEST_OWNER_ID, auth0UserId: "auth0|x", email: OWNER_EMAIL },
      TEST_AUTH0_SECRET,
    );
    const res = await fetchApp(app, "/api/whoami", {
      headers: { Cookie: `ep_session=${sealed}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.specialistId).toBe(TEST_OWNER_ID);
    expect(body.method).toBe("session");
  });

  it("Bearer wins when both a session cookie and a bearer are present", async () => {
    const sealed = await sealSession(
      { specialistId: "spec-session-other", auth0UserId: "auth0|s", email: "s@test" },
      TEST_AUTH0_SECRET,
    );
    const res = await fetchApp(app, "/api/whoami", {
      headers: { ...bearer(OWNER_BEARER), Cookie: `ep_session=${sealed}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.specialistId).toBe(TEST_OWNER_ID);
    expect(body.method).toBe("bearer");
  });

  it("optionalAuth proceeds unauthenticated with no eqAuth (free poll path)", async () => {
    const res = await fetchApp(app, "/api/maybe");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ authenticated: false, specialistId: null });
  });

  it("optionalAuth resolves a valid bearer", async () => {
    const res = await fetchApp(app, "/api/maybe", { headers: bearer(OWNER_BEARER) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ authenticated: true, specialistId: TEST_OWNER_ID });
  });

  it("successful validation fires accountClient.touchLastUsed with the key hash (§1.5)", async () => {
    await fetchApp(app, "/api/whoami", { headers: bearer(OWNER_BEARER) });
    expect(h.accountClient.touchCalls).toContain(hashKey(OWNER_BEARER));
  });

  it("failed validation does not fire touchLastUsed", async () => {
    await fetchApp(app, "/api/whoami", { headers: bearer("eqk-unknown") });
    expect(h.accountClient.touchCalls).toHaveLength(0);
  });
});
