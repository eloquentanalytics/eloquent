/**
 * Verify that complete mounts the shared eloquentsurfaces requestLogger
 * (via installHonoLogging in server.ts createApp) so every incoming request
 * — including the unauthenticated /health probe that pre-dated the journald
 * epic — produces exactly one structured http_request log line.
 *
 * Spec: project memory file project_logging_destination.md + Taskwarrior
 * task 67 (now closed).
 */

import { describe, it, expect } from "vitest";
import { Pool } from "pg";
import pino from "pino";
import { Writable } from "node:stream";
import { createApp } from "../../src/server.js";
import type { HandlerDeps } from "../../src/handler.js";

function bufferedLogger(): {
  logger: pino.Logger;
  lines: () => Array<Record<string, unknown>>;
} {
  const chunks: string[] = [];
  const sink = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString("utf8"));
      cb();
    },
  });
  const logger = pino(
    {
      level: "info",
      base: { service: "complete" },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    sink,
  );
  return {
    logger,
    lines: () =>
      chunks
        .join("")
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

function buildApp(logger: pino.Logger) {
  const pool = { query: async () => ({ rows: [] }) } as unknown as Pool;
  const deps: HandlerDeps = {
    pool,
    waitBudgetMs: 1000,
    pollIntervalMs: 100,
    jobDeadlineMs: 60_000,
    logger,
  };
  return createApp(deps, { logger });
}

describe("complete — request-logger middleware", () => {
  it("emits one http_request line on GET /health with method, path, status, duration, request_id", async () => {
    const { logger, lines } = bufferedLogger();
    const app = buildApp(logger);

    const res = await app.request("http://localhost/health");
    expect(res.status).toBe(200);

    const http = lines().filter((l) => l.msg === "http_request");
    expect(http.length).toBe(1);
    const log = http[0]!;
    expect(log.method).toBe("GET");
    expect(log.path).toBe("/health");
    expect(log.status).toBe(200);
    expect(typeof log.duration_ms).toBe("number");
    expect(typeof log.request_id).toBe("string");
    expect((log.request_id as string).length).toBeGreaterThan(0);
  });

  it("stamps X-Request-Id on the response and reuses it across the journal entries", async () => {
    const { logger, lines } = bufferedLogger();
    const app = buildApp(logger);

    const res = await app.request("http://localhost/health");
    const headerId = res.headers.get("X-Request-Id");
    expect(headerId).toBeTruthy();

    const http = lines().filter((l) => l.msg === "http_request");
    expect(http[0]!.request_id).toBe(headerId);
  });

  it("honors an inbound X-Request-Id header for cross-service correlation", async () => {
    const { logger, lines } = bufferedLogger();
    const app = buildApp(logger);

    const res = await app.request("http://localhost/health", {
      headers: { "x-request-id": "polls-upstream-id-42" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Request-Id")).toBe("polls-upstream-id-42");

    const http = lines().filter((l) => l.msg === "http_request");
    expect(http[0]!.request_id).toBe("polls-upstream-id-42");
  });
});
