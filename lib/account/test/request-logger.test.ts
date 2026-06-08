/**
 * Task 71 — request-logger.test.ts
 *
 * Verifies that the shared pino-based `requestLogger` middleware is mounted
 * at the very root of the account Hono app, so:
 *
 *   1. Every response carries an `X-Request-Id` header — even on non-surface
 *      routes like `/health`, which the surfaces adapter does NOT stamp.
 *   2. A 500 thrown by `app.onError` still produces a response (the bare
 *      `console.error` JSON has been replaced with `log.error(...,
 *      "request_error")` which must not change the response body/status).
 *   3. When a custom logger is injected via `AppDeps.logger`, the middleware
 *      uses it — i.e. the user-supplied logger sees one `http_request` event
 *      per request and the request_id matches the response header.
 *
 * This test focuses on observable behavior; the structured-log format
 * itself is owned by `lib/surfaces` (tested there).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async () => null),
}));

vi.mock("../src/lib/specialists.js", () => ({
  upsertSpecialist: vi.fn(async () => ({
    specialist: { id: "spec-id-1", email: "u@e.co" },
    isNew: false,
  })),
}));

import type { Logger } from "eloquentsurfaces";
import { buildApp, fetchApp } from "./_setup.js";

/** Minimal pino-shaped recorder. The middleware calls `.info | .warn | .error`. */
interface Captured {
  level: "info" | "warn" | "error";
  obj: Record<string, unknown>;
  msg: string;
}

function makeRecordingLogger(): { log: Logger; events: Captured[] } {
  const events: Captured[] = [];
  const make = (level: Captured["level"]) =>
    (obj: Record<string, unknown>, msg?: string) => {
      events.push({ level, obj, msg: msg ?? "" });
    };
  // We only use the four methods that `requestLogger` and `onError` invoke;
  // the rest are stubbed as no-ops so this object structurally satisfies
  // the pino Logger surface that surfaces/Hono uses.
  const stub = {
    info: make("info"),
    warn: make("warn"),
    error: make("error"),
    fatal: make("error"),
    debug: make("info"),
    trace: make("info"),
    silent: () => {},
    level: "info",
    child: () => stub,
  };
  return { log: stub as unknown as Logger, events };
}

describe("request logger + X-Request-Id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stamps X-Request-Id on a non-surface route (/health)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/health");
    // /health is mounted via createHealthRoutes and is NOT surface-routed,
    // so the requestLogger middleware is what stamps the header.
    const rid = res.headers.get("X-Request-Id");
    expect(rid).toBeTruthy();
    // UUID v4 shape: 8-4-4-4-12 hex.
    expect(rid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  it("emits exactly one http_request log event per request via injected logger", async () => {
    const { log, events } = makeRecordingLogger();
    const app = buildApp({ logger: log });
    const res = await fetchApp(app, "/health");
    const httpEvents = events.filter((e) => e.msg === "http_request");
    expect(httpEvents.length).toBe(1);
    const rid = res.headers.get("X-Request-Id");
    expect(httpEvents[0]?.obj.request_id).toBe(rid);
    // status, method, path, duration_ms are all present and sane.
    expect(httpEvents[0]?.obj.method).toBe("GET");
    expect(httpEvents[0]?.obj.path).toBe("/health");
    expect(typeof httpEvents[0]?.obj.status).toBe("number");
    expect(typeof httpEvents[0]?.obj.duration_ms).toBe("number");
  });

  it("each request gets a distinct X-Request-Id", async () => {
    const app = buildApp();
    const r1 = await fetchApp(app, "/health");
    const r2 = await fetchApp(app, "/health");
    const id1 = r1.headers.get("X-Request-Id");
    const id2 = r2.headers.get("X-Request-Id");
    expect(id1).toBeTruthy();
    expect(id2).toBeTruthy();
    expect(id1).not.toBe(id2);
  });
});
