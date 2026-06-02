/**
 * The tool_call -> backend leg. `runDispatch` is the library-owned sequence a
 * surface triggers via `ctx.dispatch(call)`; `httpProxyHandler` is a generic
 * ToolHandler that forwards a call to a remote backend service.
 */

import { BackendError, ToolNotFoundError } from "./errors.js";
import type {
  AuthConfig,
  Backend,
  DispatchResult,
  Presenter,
  RequestContext,
  ToolCall,
  ToolHandler,
} from "./types.js";

/**
 * Resolve -> record intent -> invoke -> present. Never returns a half-populated
 * result on failure: it throws a typed error which the traced wrapper maps via
 * commonErrorHandler.
 */
export async function runDispatch<T = unknown>(
  call: ToolCall,
  ctx: RequestContext,
  backend: Backend,
  presenters: Record<string, Presenter>,
): Promise<DispatchResult<T>> {
  // 1. Resolve.
  const handler = backend.handlers[call.tool];
  if (!handler) {
    throw new ToolNotFoundError(call.tool);
  }

  // 2. Record intent — so the activation middleware can read it back.
  ctx.set("tool", call.tool);

  // 3. Invoke. A throw propagates as a typed error (mapped by the traced wrapper).
  const result = (await handler(call, ctx)) as T;

  // 4. Present (request side). Backend never builds the Response.
  const presenter = presenters[call.tool];
  const response = presenter ? presenter(result, ctx) : ctx.json(result as unknown);

  return { tool: call.tool, result, response };
}

/**
 * A ToolHandler that forwards the ToolCall to an HTTP backend. Lets a surface
 * route to a separate backend service with no custom code.
 */
export function httpProxyHandler(opts: { baseUrl: string; auth?: AuthConfig }): ToolHandler {
  const base = opts.baseUrl.replace(/\/$/, "");
  return async (call: ToolCall): Promise<unknown> => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (opts.auth?.kind === "bearer" && opts.auth.token) {
      headers.authorization = `Bearer ${opts.auth.token}`;
    }

    let res: Response;
    try {
      res = await fetch(`${base}/tools/${encodeURIComponent(call.tool)}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          tool: call.tool,
          args: call.args,
          surface_id: call.surface_id,
          principal: call.principal,
          request_id: call.request_id,
        }),
      });
    } catch (err) {
      throw new BackendError(`Remote backend unreachable: ${(err as Error).message}`, 502);
    }

    if (!res.ok) {
      throw new BackendError(`Remote backend returned ${res.status}`, res.status >= 500 ? res.status : 502);
    }

    const contentType = res.headers.get("content-type") || "";
    return contentType.includes("application/json") ? await res.json() : await res.text();
  };
}
