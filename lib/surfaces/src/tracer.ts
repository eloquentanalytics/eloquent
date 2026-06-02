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
import type { Handler, Middleware, RequestContext, SurfaceMetadata, TelemetrySink } from "./types.js";

export interface TraceServices {
  sink: TelemetrySink;
  siteId?: string;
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
