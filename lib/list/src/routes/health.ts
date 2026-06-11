import { Hono } from "hono";
import type postgres from "postgres";

/**
 * Health check route. Returns 200 JSON with the db connectivity status
 * — `db: "up"` when `SELECT 1` succeeds against Postgres, `db: "down"`
 * when it throws (so the orchestrator can distinguish a service-up but
 * db-flaky case from a totally-dead service).
 *
 * Mirrors the lookup sibling's pattern, but emits the SPEC §2 shape
 * (`{status, db}` with the db field as `up`/`down`).
 */
export function createHealthRoutes(db: postgres.Sql): Hono {
  const app = new Hono();

  app.get("/health", async (c) => {
    let dbStatus: "up" | "down" = "up";
    try {
      await db`SELECT 1`;
    } catch {
      dbStatus = "down";
    }
    return c.json({
      status: "ok",
      service: "list",
      db: dbStatus,
      timestamp: new Date().toISOString(),
    });
  });

  return app;
}
