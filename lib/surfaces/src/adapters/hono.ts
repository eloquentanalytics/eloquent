/**
 * Hono adapter. The ONLY place in core+adapter where Hono's Context is touched.
 * Maps a Hono Context to the framework-neutral RequestContext, assigns the
 * request_id, resolves the principal once per request, and exposes the verb
 * methods + `use` as a SurfaceRouter. Tracing itself is neutral (see tracer.ts);
 * this adapter just supplies the context the traced handlers run against.
 */

import type { Context, Hono } from "hono";

export { installHonoLogging, requestLogger } from "./hono-logger.js";
export type { RequestLoggerOptions } from "./hono-logger.js";
import { commonErrorHandler } from "../errors.js";
import { generateRequestId } from "../telemetry.js";
import { runDispatch } from "../tool-call.js";
import type {
  AdapterRuntime,
  ConfigurableRouter,
  DispatchResult,
  Handler,
  Middleware,
  Principal,
  RequestContext,
  ToolCall,
} from "../types.js";

// Hono's get/set are typed against ContextVariableMap; we use arbitrary string
// keys for request-scoped values, so go through a loose view.
type LooseStore = {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
};

function resolveClientIp(c: Context): string {
  const fwd = c.req.header("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return c.req.header("x-real-ip") || "unknown";
}

export function honoAdapter(app: Hono): ConfigurableRouter {
  let runtime: AdapterRuntime | undefined;

  function buildContext(c: Context): RequestContext {
    const store = c as unknown as LooseStore;

    // Per-context "did this layer mutate the response" flag. Each middleware /
    // handler gets its own RequestContext, so a pass-through's own mutations are
    // tracked independently of the downstream surface it wraps. The tracer reads
    // this via hasActed() to apply the emit-when-acted rule.
    let acted = false;

    // Build a Response that preserves every header already staged on the Hono
    // context (via setHeader -> c.header, across all layers — e.g. a Content-Type
    // a surface set, or a header a pass-through stamped before next()), and only
    // applies the responder's default Content-Type when none was set. This is
    // what stops c.text()/c.html() from clobbering an explicit Content-Type.
    const buildBody = (body: string, status: number | undefined, defaultContentType: string): Response => {
      const headers = new Headers(c.res.headers);
      if (!headers.has("content-type")) headers.set("content-type", defaultContentType);
      return new Response(body, { status: status ?? 200, headers });
    };

    const ctx: RequestContext = {
      method: c.req.method,
      path: c.req.path,
      url: c.req.url,
      clientIp: resolveClientIp(c),

      get principal(): Principal {
        return (store.get("principal") as Principal | undefined) ?? { kind: "anonymous" };
      },

      header: (name) => c.req.header(name),
      query: (name) => c.req.query(name),

      jsonBody: <T = unknown>() => c.req.json() as Promise<T>,
      textBody: () => c.req.text(),

      get: <T = unknown>(key: string) => store.get(key) as T | undefined,
      set: (key, value) => store.set(key, value),

      setHeader: (name, value) => {
        acted = true;
        c.header(name, value);
      },

      json: (data, status) => buildBody(JSON.stringify(data), status, "application/json"),
      text: (body, status) => buildBody(body, status, "text/plain; charset=UTF-8"),
      html: (body, status) => buildBody(body, status, "text/html; charset=UTF-8"),

      get res(): Response {
        return c.res;
      },
      setResponse: (res) => {
        acted = true;
        c.res = res;
      },

      dispatch: <T = unknown>(call: ToolCall): Promise<DispatchResult<T>> => {
        if (!runtime) throw new Error("Adapter not configured: call mountAll before dispatching.");
        return runDispatch<T>(call, ctx, runtime.backend, runtime.presenters);
      },
      fail: (err) => commonErrorHandler(err, ctx),
      markActivated: () => {
        acted = true;
      },
      hasActed: () => acted,
    };

    return ctx;
  }

  async function ensureRequest(c: Context, ctx: RequestContext): Promise<void> {
    const store = c as unknown as LooseStore;
    if (!store.get("requestId")) {
      const id = generateRequestId();
      store.set("requestId", id);
      c.header("X-Request-Id", id);
    }
    if (!store.get("principal") && runtime) {
      store.set("principal", await runtime.resolvePrincipal(ctx));
    }
  }

  function registerVerb(method: "get" | "post" | "put" | "delete" | "patch" | "options") {
    return (path: string, ...handlers: Handler[]): void => {
      for (const handler of handlers) {
        app[method](path, async (c: Context) => {
          const ctx = buildContext(c);
          await ensureRequest(c, ctx);
          return (await handler(ctx)) as Response;
        });
      }
    };
  }

  return {
    get: registerVerb("get"),
    post: registerVerb("post"),
    put: registerVerb("put"),
    delete: registerVerb("delete"),
    patch: registerVerb("patch"),
    options: registerVerb("options"),
    use: (path: string, mw: Middleware): void => {
      app.use(path, async (c: Context, next) => {
        const ctx = buildContext(c);
        await ensureRequest(c, ctx);
        await mw(ctx, async () => {
          await next();
        });
      });
    },
    configure: (rt: AdapterRuntime): void => {
      runtime = rt;
    },
  };
}
