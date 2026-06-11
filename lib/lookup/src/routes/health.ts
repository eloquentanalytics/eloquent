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
    return c.json({
      status: "ok",
      service: "lookup",
      db: dbStatus,
      timestamp: new Date().toISOString(),
    });
  });

  return app;
}
