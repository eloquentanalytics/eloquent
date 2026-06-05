import { Hono } from "hono";
import type postgres from "postgres";

export function createHealthRoutes(db: postgres.Sql): Hono {
  const health = new Hono();

  health.get("/health", async (c) => {
    let dbOk = false;
    try {
      await db`SELECT 1`;
      dbOk = true;
    } catch {
      // db check failed
    }

    return c.json({
      status: "ok",
      service: "account",
      db: dbOk ? "ok" : "error",
      timestamp: new Date().toISOString(),
    });
  });

  return health;
}
