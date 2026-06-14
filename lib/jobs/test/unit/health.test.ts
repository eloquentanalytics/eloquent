/**
 * §5.1 GET /health — HTTP status reflects DB probe result.
 *
 * Spec: lib/jobs/spec/SPEC.md §5.1
 *   "When `db` is `"error"`, the HTTP status MUST be `503`."
 *
 * Two invariants:
 *   1. DB probe succeeds  → 200, body.db === "ok", body.status === "ok"
 *   2. DB probe throws    → 503, body.db === "error", body.status !== "ok"
 *
 * The route is unauthenticated; no auth setup is needed.
 */

import { describe, it, expect } from "vitest";
import { Pool } from "pg";
import pino from "pino";
import { createApp } from "../../src/server.js";
import type { HandlerDeps } from "../../src/handler.js";

function buildApp(poolQuery: () => Promise<unknown>) {
  const pool = { query: poolQuery } as unknown as Pool;
  const logger = pino({ level: "silent" });
  const deps: HandlerDeps = {
    pool,
    waitBudgetMs: 1000,
    pollIntervalMs: 100,
    jobDeadlineMs: 60_000,
    logger,
  };
  return createApp(deps, { logger });
}

describe("GET /health — §5.1 status code reflects DB probe", () => {
  it("returns 200 with db:'ok' when the DB probe succeeds", async () => {
    const app = buildApp(() => Promise.resolve({ rows: [] }));
    const res = await app.request("http://localhost/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.db).toBe("ok");
    expect(body.status).toBe("ok");
    expect(typeof body.timestamp).toBe("string");
    expect(body.service).toBe("complete");
  });

  it("returns 503 with db:'error' when the DB probe throws", async () => {
    const app = buildApp(() => Promise.reject(new Error("DB connection refused")));
    const res = await app.request("http://localhost/health");
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.db).toBe("error");
    // status field must NOT claim "ok" when the DB is down
    expect(body.status).not.toBe("ok");
    expect(typeof body.timestamp).toBe("string");
    expect(body.service).toBe("complete");
  });
});
