/**
 * The framework-neutral tracing wrapper. Wraps both terminal handlers and
 * pass-through middleware so every active surface is attributed identically:
 *
 *   - error mapping happens INSIDE the wrapper (commonErrorHandler in catch), so
 *     status/outcome are correct BEFORE emission (not at an app-edge onError);
 *   - emission happens in a finally, so errored requests still produce an event;
 *   - terminal surfaces emit on match (matching means handling);
 *   - pass-through surfaces emit only when they ACT — detected automatically by
 *     diffing response status + header keys across next(), or forced via
 *     ctx.markActivated().
 */

import { commonErrorHandler } from "./errors.js";
import { buildActivationEvent } from "./telemetry.js";
import type { Logger } from "./logger.js";
import type { Handler, Middleware, RequestContext, SurfaceMetadata, TelemetrySink } from "./types.js";

export interface TraceServices {
  sink: TelemetrySink;
  siteId?: string;
  /** Optional pino logger. When present, every thrown surface/tool failure emits
   *  one structured log line (error for 5xx, warn for 4xx) AFTER commonErrorHandler
   *  sets outcome. When absent, no logging occurs and existing callers are unaffected. */
  logger?: Logger;
}

/**
 * Emit one structured log line for a thrown surface/tool failure.
 * Called from both traceTerminal and tracePassthrough catch blocks, after
 * commonErrorHandler has run (so outcome is already set on ctx).
 *
 * Level: error when outcome === "error" (5xx); warn when outcome === "rejected" (4xx).
 * Fields: surface_id, request_id, tool?, error_name, error_message, error_stack.
 * No-ops silently when services.logger is undefined.
 */
function logFailure(meta: SurfaceMetadata, err: unknown, ctx: RequestContext, services: TraceServices): void {
  if (!services.logger) return;
  const outcome = ctx.get<string>("outcome");
  const fields: Record<string, unknown> = {
    surface_id: meta.pattern_id,
    request_id: ctx.get<string>("requestId"),
    tool: ctx.get<string>("tool"),
    error_name: err instanceof Error ? err.name : "Error",
    error_message: err instanceof Error ? err.message : String(err),
    error_stack: err instanceof Error ? err.stack : undefined,
  };
  if (outcome === "rejected") {
    services.logger.warn(fields, "surface failure");
  } else {
    services.logger.error(fields, "surface failure");
  }
}

/**
 * Emit at most one event per (surface_id, request_id) so a surface that matches
 * twice in a single request is not double-counted.
 */
function emitOnce(meta: SurfaceMetadata, role: "terminal" | "passthrough", ctx: RequestContext, startedAt: number, services: TraceServices): void {
  const key = `__emitted:${meta.pattern_id}`;
  if (ctx.get<boolean>(key)) return;
  ctx.set(key, true);
  services.sink(buildActivationEvent({ meta, role, ctx, startedAt, siteId: services.siteId }));
}

export function traceTerminal(meta: SurfaceMetadata, handler: Handler, services: TraceServices): Handler {
  return async (ctx: RequestContext): Promise<Response> => {
    const startedAt = Date.now();
    try {
      ctx.setResponse(await handler(ctx));
    } catch (err) {
      ctx.setResponse(commonErrorHandler(err, ctx));
      logFailure(meta, err, ctx, services);
    } finally {
      emitOnce(meta, "terminal", ctx, startedAt, services);
    }
    return ctx.res;
  };
}

export function tracePassthrough(meta: SurfaceMetadata, mw: Middleware, services: TraceServices): Middleware {
  return async (ctx: RequestContext, next: () => Promise<void>): Promise<void> => {
    const startedAt = Date.now();

    try {
      await mw(ctx, next);
    } catch (err) {
      ctx.setResponse(commonErrorHandler(err, ctx));
      logFailure(meta, err, ctx, services);
    } finally {
      // Emit only when the pass-through ACTS. "Acted" is tracked per-context by
      // the adapter (a header set, the response replaced, or markActivated()),
      // so the downstream surface this middleware wraps — which uses its own
      // context — never trips this surface's emission. This is the anti-flood
      // rule: a broad use("*") that merely calls next() emits nothing. An error
      // still emits, since the failure must stay attributable.
      const outcome = ctx.get<string>("outcome");
      const errored = outcome === "error" || outcome === "rejected";
      if (ctx.hasActed() || errored) {
        emitOnce(meta, "passthrough", ctx, startedAt, services);
      }
    }
  };
}
