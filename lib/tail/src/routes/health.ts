/**
 * Health route (SPEC §8.1).
 *
 * GET /health — unauthenticated, returns { status, service, db, journal, timestamp }.
 *
 * `journal` reports the **live** state of the journalctl child process, not
 * just whether the JournalReader handle was constructed:
 *
 *   - "following"   — reader exists AND `running === true`. Healthy.
 *   - "stopped"     — reader exists but `running === false`. The spawned
 *                     journalctl child has exited. Flips overall status to
 *                     "degraded" with HTTP 503 so Docker / the load balancer
 *                     can react.
 *   - "unavailable" — no reader was constructed (dev mode, journalctl not
 *                     installed). Status stays "ok"; this is expected.
 *
 * The `db` field still reports Postgres reachability.
 */

import { Hono } from "hono";
import type postgres from "postgres";

type JournalState = "following" | "stopped" | "unavailable";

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

    let journal: JournalState;
    if (journalReader === null) {
      journal = "unavailable";
    } else if (journalReader.running) {
      journal = "following";
    } else {
      journal = "stopped";
    }

    const status = journal === "stopped" ? "degraded" : "ok";
    const httpStatus = status === "degraded" ? 503 : 200;

    return c.json(
      {
        status,
        service: "tail",
        db: dbStatus,
        journal,
        timestamp: new Date().toISOString(),
      },
      httpStatus,
    );
  });

  return app;
}
