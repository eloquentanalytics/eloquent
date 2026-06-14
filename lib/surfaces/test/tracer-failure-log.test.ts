/**
 * Tests for the failure-detail logging contract at the tracer error funnel.
 *
 * Spec: SPEC.md § tracing_mechanism → failure_detail_logging
 *
 * Contract:
 * - A handler that throws a generic Error → logger.error called once with
 *   surface_id, error_message, error_stack, and error_name.
 * - A thrown ValidationError (4xx / outcome=rejected) → logger.warn called,
 *   not logger.error.
 * - No logger provided on TraceServices → no throw, nothing logged.
 * - The existing telemetry sink emission and the problem+json Response are
 *   unchanged by the logging addition.
 */

import { describe, expect, it, vi } from "vitest";
import { traceTerminal, tracePassthrough, type TraceServices } from "../src/tracer.js";
import { ValidationError } from "../src/errors.js";
import type { Logger } from "../src/logger.js";
import type { Principal, RequestContext, SurfaceActivationEvent, SurfaceMetadata } from "../src/types.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const META: SurfaceMetadata = {
  pattern_id: "test_surface",
  category: "standard",
  user_types: ["coding_agent"],
  description: "test surface",
  user_story: "x",
  artifacts: [],
  detection_rule: "x",
};

/**
 * Minimal fake RequestContext — just enough for the tracer and commonErrorHandler.
 */
function fakeCtx(opts: { scope?: Record<string, unknown> } = {}): RequestContext {
  const scope: Record<string, unknown> = {
    requestId: "req-test-1",
    ...(opts.scope ?? {}),
  };
  const principal: Principal = { kind: "anonymous" };
  let currentRes = new Response("", { status: 200 });

  return {
    method: "GET",
    path: "/test",
    url: "http://t/test",
    clientIp: "127.0.0.1",
    principal,
    header: () => undefined,
    query: () => undefined,
    jsonBody: async () => ({}) as never,
    textBody: async () => "",
    get: <T = unknown>(key: string) => scope[key] as T | undefined,
    set: (key, value) => {
      scope[key] = value;
    },
    setHeader: () => {},
    json: (data, status = 200) => new Response(JSON.stringify(data), { status }),
    text: (body, status = 200) => new Response(body, { status }),
    html: (body, status = 200) => new Response(body, { status }),
    get res() {
      return currentRes;
    },
    setResponse: (res) => {
      currentRes = res;
    },
    dispatch: async () => {
      throw new Error("not used");
    },
    fail: () => currentRes,
    markActivated: () => {},
    hasActed: () => false,
  };
}

/** Build a spy-based Logger fake. Only error/warn are exercised here. */
function fakeLogger(): Logger {
  return {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
    level: "info",
    silent: vi.fn(),
    isLevelEnabled: vi.fn(() => true),
  } as unknown as Logger;
}

// ---------------------------------------------------------------------------
// traceTerminal
// ---------------------------------------------------------------------------

describe("traceTerminal — failure logging", () => {
  it("calls logger.error once with surface_id / error fields when a generic Error is thrown", async () => {
    const logger = fakeLogger();
    const events: SurfaceActivationEvent[] = [];
    const services: TraceServices = {
      sink: (e) => events.push(e),
      logger,
    };

    const boom = new Error("something exploded");
    const handler = traceTerminal(META, async () => { throw boom; }, services);
    const ctx = fakeCtx();

    const res = await handler(ctx);

    // Response should be a 500 problem+json (from commonErrorHandler)
    expect(res.status).toBe(500);
    const ct = res.headers.get("content-type") ?? "";
    expect(ct).toContain("problem+json");

    // logger.error must have been called exactly once
    expect(vi.mocked(logger.error)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalled();

    const [fields, msg] = vi.mocked(logger.error).mock.calls[0]!;
    expect(msg).toBe("surface failure");
    const f = fields as Record<string, unknown>;
    expect(f.surface_id).toBe("test_surface");
    expect(f.request_id).toBe("req-test-1");
    expect(f.error_name).toBe("Error");
    expect(f.error_message).toBe("something exploded");
    expect(f.error_stack).toContain("Error: something exploded");
  });

  it("calls logger.warn (not error) when a ValidationError (4xx/rejected) is thrown", async () => {
    const logger = fakeLogger();
    const services: TraceServices = {
      sink: () => {},
      logger,
    };

    const handler = traceTerminal(META, async () => { throw new ValidationError("bad input"); }, services);
    const ctx = fakeCtx();

    const res = await handler(ctx);

    expect(res.status).toBe(400);
    expect(vi.mocked(logger.warn)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();

    const [fields, msg] = vi.mocked(logger.warn).mock.calls[0]!;
    expect(msg).toBe("surface failure");
    const f = fields as Record<string, unknown>;
    expect(f.surface_id).toBe("test_surface");
    expect(f.error_name).toBe("ValidationError");
    expect(f.error_message).toBe("bad input");
  });

  it("does not throw and logs nothing when no logger is provided", async () => {
    const events: SurfaceActivationEvent[] = [];
    const services: TraceServices = {
      sink: (e) => events.push(e),
      // no logger
    };

    const handler = traceTerminal(META, async () => { throw new Error("silent boom"); }, services);
    const ctx = fakeCtx();

    // Should not throw — commonErrorHandler turns it into a response
    await expect(handler(ctx)).resolves.toBeDefined();

    // Telemetry sink should still fire
    expect(events).toHaveLength(1);
    expect(events[0]!.outcome).toBe("error");
  });

  it("telemetry sink still fires and response is problem+json even with a logger present", async () => {
    const logger = fakeLogger();
    const events: SurfaceActivationEvent[] = [];
    const services: TraceServices = {
      sink: (e) => events.push(e),
      logger,
    };

    const handler = traceTerminal(META, async () => { throw new Error("logged and sunk"); }, services);
    const ctx = fakeCtx();
    const res = await handler(ctx);

    // Both the log and the event fire
    expect(vi.mocked(logger.error)).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(1);
    expect(events[0]!.outcome).toBe("error");

    // Response is still a valid problem+json
    const body = (await res.json()) as { type: string; status: number };
    expect(body.status).toBe(500);
    expect(body.type).toContain("internal");
  });

  it("omits the tool field when ctx has no tool set", async () => {
    const logger = fakeLogger();
    const services: TraceServices = {
      sink: () => {},
      logger,
    };

    const handler = traceTerminal(META, async () => { throw new Error("no tool"); }, services);
    const ctx = fakeCtx(); // no tool in scope

    await handler(ctx);

    const [fields] = vi.mocked(logger.error).mock.calls[0]!;
    const f = fields as Record<string, unknown>;
    expect(f.tool).toBeUndefined();
  });

  it("includes the tool field when ctx has one stamped", async () => {
    const logger = fakeLogger();
    const services: TraceServices = {
      sink: () => {},
      logger,
    };

    const handler = traceTerminal(META, async () => { throw new Error("with tool"); }, services);
    const ctx = fakeCtx({ scope: { tool: "my_tool" } });

    await handler(ctx);

    const [fields] = vi.mocked(logger.error).mock.calls[0]!;
    const f = fields as Record<string, unknown>;
    expect(f.tool).toBe("my_tool");
  });
});

// ---------------------------------------------------------------------------
// tracePassthrough
// ---------------------------------------------------------------------------

describe("tracePassthrough — failure logging", () => {
  it("calls logger.error when a middleware throws a generic Error", async () => {
    const logger = fakeLogger();
    const events: SurfaceActivationEvent[] = [];
    const services: TraceServices = {
      sink: (e) => events.push(e),
      logger,
    };

    const mw = tracePassthrough(META, async () => { throw new Error("mw boom"); }, services);
    const ctx = fakeCtx();

    await mw(ctx, async () => {});

    expect(vi.mocked(logger.error)).toHaveBeenCalledTimes(1);
    const [fields, msg] = vi.mocked(logger.error).mock.calls[0]!;
    expect(msg).toBe("surface failure");
    const f = fields as Record<string, unknown>;
    expect(f.surface_id).toBe("test_surface");
    expect(f.error_name).toBe("Error");
    expect(f.error_message).toBe("mw boom");
  });

  it("calls logger.warn when a passthrough middleware throws a ValidationError", async () => {
    const logger = fakeLogger();
    const services: TraceServices = {
      sink: () => {},
      logger,
    };

    const mw = tracePassthrough(META, async () => { throw new ValidationError("rejected by mw"); }, services);
    const ctx = fakeCtx();

    await mw(ctx, async () => {});

    expect(vi.mocked(logger.warn)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
  });

  it("does not throw and logs nothing when no logger is provided and passthrough throws", async () => {
    const events: SurfaceActivationEvent[] = [];
    const services: TraceServices = {
      sink: (e) => events.push(e),
      // no logger
    };

    const mw = tracePassthrough(META, async () => { throw new Error("silent mw"); }, services);
    const ctx = fakeCtx();

    await expect(mw(ctx, async () => {})).resolves.toBeUndefined();

    // Telemetry still fires (errored pass-throughs always emit)
    expect(events).toHaveLength(1);
    expect(events[0]!.outcome).toBe("error");
  });
});
