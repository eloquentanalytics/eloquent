/**
 * auth-master.test.ts — SPEC §8.2 requireMaster.
 *
 * The list-local master gate built on getAuth(c)?.isMaster. Composed
 * here with the real shared middleware (the same composition app code
 * uses for master-gated write/admin routes, §8.2 — deferred routes, live gate).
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
} from "./_auth-setup.js";

describe("requireMaster (SPEC §8.2)", () => {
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
    app.use("/api/list/*", createAuthMiddleware(validator));
    app.use("/api/list", requireMaster);
    app.post("/api/list", (c) => c.json({ ok: true }, 201));
    // read route does NOT have requireMaster
    app.get("/api/list", (c) => c.json({ lists: [] }));
  });

  it("master key passes the write gate", async () => {
    const res = await fetchApp(app, "/api/list", {
      method: "POST",
      headers: bearer(MASTER_KEY),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("valid non-master bearer → 403 {\"error\":\"Master key required\"}", async () => {
    const res = await fetchApp(app, "/api/list", {
      method: "POST",
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Master key required" });
  });

  it("unauthenticated → 401 from the middleware before the master gate", async () => {
    const res = await fetchApp(app, "/api/list", { method: "POST" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("valid non-master bearer can still reach read routes (no requireMaster)", async () => {
    const res = await fetchApp(app, "/api/list", {
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(200);
  });
});
