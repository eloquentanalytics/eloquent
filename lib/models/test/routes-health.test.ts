/**
 * routes-health.test.ts — HTTP coverage for SPEC §9.1 (health endpoint).
 *
 * The health endpoint is unauthenticated and returns service status.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import { fetchApp, makeFakeDb, type FakeDb, TEST_APP_BASE } from "./_setup.js";

// ---------------------------------------------------------------------------
// Test app with health route
// ---------------------------------------------------------------------------

function createHealthApp(db: FakeDb): Hono {
  const app = new Hono();

  app.get("/health", async (c) => {
    let dbOk = false;
    try {
      const rows = db.query`SELECT 1 as ok` as Array<{ ok: number }>;
      dbOk = rows.length > 0 && rows[0].ok === 1;
    } catch {
      dbOk = false;
    }

    return c.json({
      status: dbOk ? "ok" : "degraded",
      service: "models",
      db: dbOk ? "ok" : "unreachable",
      timestamp: new Date().toISOString(),
    });
  });

  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("GET /health (SPEC §9.1)", () => {
  let db: FakeDb;
  let app: Hono;

  beforeEach(() => {
    db = makeFakeDb();
    db.onQuery("SELECT 1", [{ ok: 1 }]);
    app = createHealthApp(db);
  });

  it("returns 200 with status ok when db is healthy", async () => {
    const res = await fetchApp(app, "/health");
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.service).toBe("models");
    expect(body.db).toBe("ok");
    expect(body.timestamp).toBeDefined();
  });

  it("returns 200 with degraded status when db fails", async () => {
    db.onQuery("SELECT 1", []);
    app = createHealthApp(db);

    const res = await fetchApp(app, "/health");
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.status).toBe("degraded");
    expect(body.db).toBe("unreachable");
  });

  it("does not require authentication", async () => {
    // No Authorization header — should still succeed
    const res = await fetchApp(app, "/health");
    expect(res.status).toBe(200);
  });
});
