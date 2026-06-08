/**
 * Hono request-log middleware. Pairs with the pino logger from `../logger.ts`
 * and emits exactly ONE `http_request` log line per request, on completion
 * (including when the downstream handler throws). Designed to be mounted at the
 * root of a Hono app via `app.use('*', requestLogger(log))` so it covers BOTH
 * surface-routed and non-surface routes.
 *
 * Request ID handling: if the surfaces Hono adapter has already stamped a
 * `requestId` into the Hono context (see `adapters/hono.ts` `ensureRequest`),
 * we reuse it. If not — i.e. this is a non-surface route — we generate one and
 * stamp it into both the context AND the `X-Request-Id` response header, so
 * every request observed by this middleware has a correlatable id.
 */
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { Logger } from "../logger.js";
import { classifyUserAgent, generateRequestId, setDefaultSinkLogger } from "../telemetry.js";

export interface RequestLoggerOptions {
  /** Optional: provide a function to extract a stable user/principal id from the Hono context. */
  userId?: (c: Context) => string | undefined;
}

// Hono's typed get/set are keyed by ContextVariableMap; this middleware uses
// arbitrary string keys (`requestId`, `principal`) shared with the surfaces
// adapter, so we go through a loose view.
type LooseStore = {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
};

/**
 * Resolve the client IP from forward headers. Mirrors the helper in
 * `adapters/hono.ts` — kept inline here because that one is module-private and
 * this middleware is meant to be standalone (can be mounted without the
 * surfaces adapter being in use).
 */
function resolveClientIp(c: Context): string {
  const fwd = c.req.header("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return c.req.header("x-real-ip") || "unknown";
}

export function requestLogger(logger: Logger, opts?: RequestLoggerOptions): MiddlewareHandler {
  return async (c, next) => {
    const startedAt = Date.now();
    const store = c as unknown as LooseStore;

    let requestId = store.get("requestId") as string | undefined;
    if (!requestId) {
      // Honor an inbound `X-Request-Id` header (correlation chain propagated
      // from an upstream service) when present; fall back to a fresh UUID for
      // direct or unchained requests.
      requestId = c.req.header("x-request-id") ?? generateRequestId();
      store.set("requestId", requestId);
      c.header("X-Request-Id", requestId);
    }

    try {
      await next();
    } finally {
      const status = c.res.status;
      const userId =
        opts?.userId?.(c) ?? (store.get("principal") as { id?: string } | undefined)?.id;
      const ua = c.req.header("user-agent") ?? "";
      const payload = {
        request_id: requestId,
        method: c.req.method,
        path: c.req.path,
        status,
        duration_ms: Date.now() - startedAt,
        user_id: userId,
        client_type: classifyUserAgent(ua).type,
        ip: resolveClientIp(c),
      };

      if (status >= 500) {
        logger.error(payload, "http_request");
      } else if (status >= 400) {
        logger.warn(payload, "http_request");
      } else {
        logger.info(payload, "http_request");
      }
    }
  };
}

/**
 * One-call wiring for host services. Binds the logger as the surfaces
 * default-sink logger (so `surface_activation` events flow through the same
 * pino instance) AND mounts `requestLogger` at the root of the app (so every
 * incoming request — surface-routed or not — emits one `http_request` line).
 *
 * Call this once at app startup, BEFORE registering any routes, so the
 * middleware applies to every route. Replaces the two-step pattern:
 *
 *     setDefaultSinkLogger(log);
 *     app.use("*", requestLogger(log));
 */
export function installHonoLogging<E extends Pick<Hono, "use">>(
  app: E,
  logger: Logger,
  opts?: RequestLoggerOptions,
): void {
  setDefaultSinkLogger(logger);
  app.use("*", requestLogger(logger, opts));
}
