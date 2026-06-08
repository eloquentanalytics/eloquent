import { Writable } from "node:stream";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSink, setDefaultSinkLogger } from "../src/telemetry.js";
import type { SurfaceActivationEvent } from "../src/types.js";

/**
 * Build a pino logger that writes to an in-memory buffer instead of stdout,
 * mirroring the pattern in logger.test.ts so we can assert on captured lines.
 */
function bufferedLogger(): { logger: pino.Logger; lines: () => string[] } {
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
      base: { service: "test" },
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
        .filter((l) => l.length > 0),
  };
}

function makeEvent(): SurfaceActivationEvent {
  return {
    timestamp: "2026-06-07T00:00:00.000Z",
    event: "surface_activation",
    request_id: "req-123",
    surface_id: "test.surface",
    surface_category: "test",
    method: "GET",
    path: "/test",
    status: 200,
    latency_ms: 5,
    client_ip: "127.0.0.1",
    client_type: "browser",
    user_agent: "test-agent",
    visitor_fingerprint: "abc123def456",
    surface_role: "terminal",
    outcome: "ok",
  };
}

describe("defaultSink", () => {
  beforeEach(() => {
    // Ensure each test starts with no logger bound.
    setDefaultSinkLogger(undefined);
  });

  afterEach(() => {
    // Reset binding so other suites are unaffected.
    setDefaultSinkLogger(undefined);
    vi.restoreAllMocks();
  });

  it("writes the event as JSON to stdout when no logger is bound", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const event = makeEvent();

    defaultSink(event);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(JSON.stringify(event));
  });

  it("routes events through the bound pino logger and skips console.log", () => {
    const { logger, lines } = bufferedLogger();
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    setDefaultSinkLogger(logger);
    const event = makeEvent();

    defaultSink(event);

    expect(spy).not.toHaveBeenCalled();
    const out = lines();
    expect(out.length).toBe(1);
    const parsed = JSON.parse(out[0]!) as {
      msg: string;
      surface_activation: SurfaceActivationEvent;
    };
    expect(parsed.msg).toBe("surface_activation");
    expect(parsed.surface_activation).toEqual(event);
  });

  it("reverts to console.log after the logger is cleared with undefined", () => {
    const { logger } = bufferedLogger();
    setDefaultSinkLogger(logger);
    setDefaultSinkLogger(undefined);

    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const event = makeEvent();

    defaultSink(event);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(JSON.stringify(event));
  });
});
