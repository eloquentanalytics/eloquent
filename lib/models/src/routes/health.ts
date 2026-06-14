/**
 * Health route (SPEC §9.1).
 *
 * GET /health — unauthenticated, returns { status, service, db, timestamp }.
 */

import { Hono } from "hono";
import type postgres from "postgres";

export function createHealthRoutes(db: postgres.Sql): Hono {
  const app = new Hono();

  app.get("/health", async (c) => {
    let dbStatus = "ok";
    try {
      await db`SELECT 1`;
    } catch {
      dbStatus = "error";
    }

    return c.json(
      {
        status: dbStatus === "ok" ? "ok" : "degraded",
        service: "models",
        db: dbStatus,
        timestamp: new Date().toISOString(),
      },
      dbStatus === "ok" ? 200 : 503,
    );
  });

  return app;
}
