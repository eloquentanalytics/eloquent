/**
 * Health route (SPEC §8.1).
 *
 * GET /health — unauthenticated, returns { status, service, journal, timestamp }.
 * The journal field indicates whether the service can read from journald.
 */

import { Hono } from "hono";
import type postgres from "postgres";
import type { JournalReader } from "../journal.js";

export function createHealthRoutes(
  db: postgres.Sql,
  journalReader: { running: boolean } | null,
): Hono {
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
      service: "tail",
      db: dbStatus,
      journal: journalReader?.running ? "following" : "stopped",
      timestamp: new Date().toISOString(),
    });
  });

  return app;
}
