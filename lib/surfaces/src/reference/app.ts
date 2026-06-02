/**
 * createReferenceApp — a fully deployable demo wired to { mirror, llm }. Spin it
 * up, point an agent at it, hit any registered surface, and watch the activation
 * telemetry. The skeleton a real host clones and then swaps the backend on.
 */

import { Hono } from "hono";
import { honoAdapter } from "../adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../registry.js";
import { builtinSurfaces } from "../surfaces/index.js";
import { defaultSink } from "../telemetry.js";
import type { Principal, SurfaceRegistration, SurfacesConfig, TelemetrySink, ToolCall } from "../types.js";
import { createReferenceBackend, type ReferenceBackendOptions } from "./backend.js";
import { edgeErrorHandler } from "./errors.js";

// Re-export the reference backend tools so the `eloquentsurfaces/reference`
// entry point matches the public API sketch ("echo" = mirror, "complete" = llm).
export { mirrorHandler } from "./mirror_handler.js";
export { llmHandler } from "./llm_handler.js";
export { createReferenceBackend, type ReferenceBackendOptions } from "./backend.js";

const REFERENCE_SURFACE_ID = "reference_tool_invocation";

/**
 * An active tool-routing surface: POST /api/echo -> mirror, POST /api/complete
 * -> llm. It builds a ToolCall and delegates to ctx.dispatch. References both
 * tools by name so mountAll validates them against the backend.
 */
const referenceInvocationSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: REFERENCE_SURFACE_ID,
    category: "standard",
    user_types: ["coding_agent"],
    description: "Reference HTTP endpoints that normalize a request into a tool_call and dispatch it",
    user_story:
      "As an agent, I POST to /api/echo or /api/complete to see the request -> tool_call -> backend spine end to end, because the reference app makes the abstraction concrete.",
    artifacts: ["POST /api/echo", "POST /api/complete"],
    detection_rule: "POST request to /api/echo or /api/complete",
  },
  tools: ["mirror", "llm"],
  mount(router) {
    const makeCall = (tool: string, args: unknown, requestId: string, principal: Principal): ToolCall => ({
      tool,
      args,
      surface_id: REFERENCE_SURFACE_ID,
      principal,
      request_id: requestId,
    });

    router.post("/api/echo", async (ctx) => {
      const args = await ctx.jsonBody().catch(() => ({}));
      const { response } = await ctx.dispatch(
        makeCall("mirror", args, ctx.get<string>("requestId") ?? "", ctx.principal),
      );
      return response;
    });

    router.post("/api/complete", async (ctx) => {
      const args = await ctx.jsonBody().catch(() => ({}));
      const { response } = await ctx.dispatch(
        makeCall("llm", args, ctx.get<string>("requestId") ?? "", ctx.principal),
      );
      return response;
    });
  },
};

export interface ReferenceAppOptions {
  telemetry?: TelemetrySink;
  backend?: ReferenceBackendOptions;
}

export function createReferenceApp(config: SurfacesConfig, opts: ReferenceAppOptions = {}): Hono {
  // Self-contained demo: start from a clean registry so repeated calls are safe.
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(referenceInvocationSurface);

  const app = new Hono();
  app.onError((err) => edgeErrorHandler(err));

  const backend = createReferenceBackend(opts.backend);
  mountAll(honoAdapter(app), {
    backend,
    config,
    telemetry: opts.telemetry ?? defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  return app;
}
