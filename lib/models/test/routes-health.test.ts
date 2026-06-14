/**
 * routes-health.test.ts — HTTP coverage for SPEC §9.1 (health endpoint).
 *
 * Exercises the REAL handler (createHealthRoutes) via createFakeSql so that
 * a regression in health.ts is caught here. The old mini-app reimplementation
 * tested a corrected copy of the handler, not the handler itself.
 *
 * DB-failure case FAILS on origin/main because the real handler returns
 * status:"ok" and HTTP 200 regardless of the probe result.
 */

import { describe, it, expect, beforeEach } from "vitest";
import type postgres from "postgres";
import { createHealthRoutes } from "../src/routes/health.js";
import { createFakeSql, type FakeSql } from "./_auth-setup.js";
import { fetchApp } from "./_setup.js";

// ---------------------------------------------------------------------------
// Tests against the REAL handler
// ---------------------------------------------------------------------------

describe("GET /health (SPEC §9.1) — real createHealthRoutes handler", () => {
  let sql: FakeSql;

  beforeEach(() => {
    sql = createFakeSql();
  });

  it("returns 200 + status:ok + db:ok when SELECT 1 succeeds", async () => {
    // Probe succeeds — handler gets rows back (non-throwing).
    sql.onQuery("SELECT 1", [{ "?column?": 1 }]);

    const app = createHealthRoutes(sql as unknown as postgres.Sql);
    const res = await fetchApp(app, "/health");

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.service).toBe("models");
    expect(body.db).toBe("ok");
    expect(typeof body.timestamp).toBe("string");
  });

  it("returns 503 + status:degraded + db:error when SELECT 1 throws", async () => {
    // Probe fails — tagged template throws.
    sql.onQuery("SELECT 1", () => {
      throw new Error("Connection refused");
    });

    const app = createHealthRoutes(sql as unknown as postgres.Sql);
    const res = await fetchApp(app, "/health");

    // This assertion FAILS on origin/main (real handler returns 200 there).
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.status).toBe("degraded");
    expect(body.service).toBe("models");
    expect(body.db).toBe("error");
    expect(typeof body.timestamp).toBe("string");
  });

  it("does not require authentication", async () => {
    sql.onQuery("SELECT 1", [{ "?column?": 1 }]);
    const app = createHealthRoutes(sql as unknown as postgres.Sql);
    // No Authorization header — should still succeed (no auth middleware on /health).
    const res = await fetchApp(app, "/health");
    expect(res.status).toBe(200);
  });
});
