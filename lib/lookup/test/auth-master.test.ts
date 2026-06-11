/**
 * auth-master.test.ts — SPEC §7.3 requireMaster gate.
 *
 * requireMaster is the lookup-local master gate, built on
 * getAuth(c)?.isMaster from the shared eloquentsurfaces/auth module.
 *
 * Tests composed with a real validator + createAuthMiddleware, verifying
 * the gate behavior against write and admin routes.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import {
  createKeyValidator,
  createAuthMiddleware,
  type Sql,
} from "eloquentsurfaces/auth";
import { requireMaster } from "../src/middleware/require-master.js";
import {
  createFakeSql,
  seedStandardKeys,
  fetchApp,
  bearer,
  MASTER_KEY,
  OWNER_BEARER,
  AGENT_BEARER,
} from "./_auth-setup.js";

describe("requireMaster (SPEC §7.3)", () => {
  let app: Hono;

  beforeEach(() => {
    const sql = createFakeSql();
    seedStandardKeys(sql);
    const validator = createKeyValidator({
      db: sql as unknown as Sql,
      schema: "account",
      masterKey: MASTER_KEY,
    });
    app = new Hono();
    app.use("/api/admin/*", createAuthMiddleware(validator));
    app.use("/api/admin/*", requireMaster);
    app.post("/api/admin/probe", (c) => c.json({ ok: true }));
  });

  it("master key passes the gate", async () => {
    const res = await fetchApp(app, "/api/admin/probe", {
      method: "POST",
      headers: bearer(MASTER_KEY),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("valid owner bearer → 403 {\"error\":\"Master key required\"}", async () => {
    const res = await fetchApp(app, "/api/admin/probe", {
      method: "POST",
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Master key required" });
  });

  it("valid agent bearer → 403 {\"error\":\"Master key required\"}", async () => {
    const res = await fetchApp(app, "/api/admin/probe", {
      method: "POST",
      headers: bearer(AGENT_BEARER),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Master key required" });
  });

  it("unauthenticated → 401 from the middleware before the master gate", async () => {
    const res = await fetchApp(app, "/api/admin/probe", { method: "POST" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });
});
