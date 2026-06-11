/**
 * auth-web-gate.test.ts — SPEC §4.6 through the REAL app factory.
 *
 * The shared web gate on the HTML shells:
 *   - unauthenticated browser → 302 /api/auth/login?returnTo=<path>
 *   - valid bearer bypasses (automation)
 *   - master key bypasses — gate parity with the API middleware [§4.9 #6]
 *   - sealed session cookie passes
 *   - invalid bearer → redirect to login
 *   - non-gated paths pass through untouched
 *
 * createAgentsApp does not mount the web distributions (service.ts
 * does), so a gate PASS surfaces as a non-302 (404 from the bare app).
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { sealSession } from "eloquentsurfaces/auth";
import { createAgentsApp, type AppDeps } from "../src/app.js";
import {
  buildAuthDeps,
  seedStandardKeys,
  fetchApp,
  bearer,
  MASTER_KEY,
  OWNER_BEARER,
  TEST_OWNER_ID,
  TEST_AUTH0_SUB,
  TEST_AUTH0_SECRET,
  OWNER_EMAIL,
  type AuthTestHarness,
} from "./_auth-setup.js";

const SESSION_COOKIE = "eq_agents_session";

describe("web gate on the HTML shells (SPEC §4.6)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(async () => {
    h = await buildAuthDeps();
    seedStandardKeys(h.sql);
    app = createAgentsApp(h.deps as unknown as AppDeps);
  });

  it("unauthenticated GET / → 302 /api/auth/login?returnTo=%2F", async () => {
    const res = await fetchApp(app, "/");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/api/auth/login?returnTo=%2F");
  });

  it("unauthenticated GET /app/ → 302 with returnTo=%2Fapp%2F", async () => {
    const res = await fetchApp(app, "/app/");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      "/api/auth/login?returnTo=%2Fapp%2F",
    );
  });

  it("valid bearer bypasses the gate", async () => {
    const res = await fetchApp(app, "/", { headers: bearer(OWNER_BEARER) });
    expect(res.status).not.toBe(302);
  });

  it("master key bypasses the gate (parity with the API middleware)", async () => {
    const res = await fetchApp(app, "/", { headers: bearer(MASTER_KEY) });
    expect(res.status).not.toBe(302);
  });

  it("invalid bearer at the gate → redirect to login", async () => {
    const res = await fetchApp(app, "/", { headers: bearer("eqk-unknown") });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/api/auth/login?returnTo=%2F");
  });

  it("sealed eq_agents_session cookie passes the gate", async () => {
    const sealed = await sealSession(
      {
        specialistId: TEST_OWNER_ID,
        auth0UserId: TEST_AUTH0_SUB,
        email: OWNER_EMAIL,
      },
      TEST_AUTH0_SECRET,
    );
    const res = await fetchApp(app, "/", {
      headers: { Cookie: `${SESSION_COOKIE}=${sealed}` },
    });
    expect(res.status).not.toBe(302);
  });

  it("garbage session cookie → redirect to login", async () => {
    const res = await fetchApp(app, "/", {
      headers: { Cookie: `${SESSION_COOKIE}=not-a-sealed-session` },
    });
    expect(res.status).toBe(302);
  });

  it("non-gated paths pass through untouched", async () => {
    h.sql.onQuery("SELECT 1", [{ ok: 1 }]);
    const res = await fetchApp(app, "/health");
    expect(res.status).toBe(200);
  });
});
