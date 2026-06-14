/**
 * Polls-local adapter that registers a Category-B "document" surface built by
 * the shared `documentSurface` factory in `eloquentsurfaces` (debulk_4 #3).
 *
 * The factory produces a framework-NEUTRAL `SurfaceRegistration` whose
 * `mount(router, mountCtx)` runs against a `SurfaceRouter` + neutral
 * `RequestContext`. polls' registry bridge (see `registry.ts`) still mounts
 * surfaces as Hono closures replayed through the activation proxy, so this
 * helper bridges the two: it hands the neutral mount a `SurfaceRouter` backed by
 * the proxied Hono app via `honoAdapter`, threading the `MountContext` the
 * bridge passes (so body builders read `cfg.baseUrl` instead of polls' `config`
 * singleton).
 *
 * Behavior is byte-identical to the prior hand-written modules: same body, same
 * `Content-Type` (the adapter's `text()` preserves a pre-set Content-Type
 * verbatim, including the charset casing Hono emits), same `Cache-Control` (or
 * its absence when `cacheControl: null`), same OpenAPI fragment (passed through
 * verbatim as the exact paths map), same `pattern_id`, and the same surface
 * activation event (routes still register through the activation proxy). The
 * factory only removes the per-module registration + header ceremony.
 */

import type { Hono } from "hono";
import { documentSurface } from "eloquentsurfaces";
import type { DocumentSurfaceSpec, MountContext, SurfacesConfig } from "eloquentsurfaces";
import { honoAdapter } from "eloquentsurfaces/hono";
import { registerSurface } from "./registry.js";
import { config } from "../config.js";

/**
 * Fallback `MountContext` for the (defensive) case where the bridge does not
 * thread a config — keeps the same `baseUrl` the body builders read today. In
 * practice `app.ts` always passes the live `surfacesConfig`, so this is only a
 * belt-and-braces default.
 */
const fallbackConfig: SurfacesConfig = {
  serviceName: "Eloquent Poll",
  baseUrl: config.APP_BASE_URL,
  humanAppPath: "/app",
};

/**
 * Build a document surface from `spec` and register it on the polls registry.
 * The neutral mount is replayed against the proxied Hono app so its routes still
 * flow through the activation middleware. The `MountContext` the bridge passes
 * as the second argument carries the live `SurfacesConfig`.
 */
export function registerDocumentSurface(spec: DocumentSurfaceSpec): void {
  const reg = documentSurface(spec);
  registerSurface({
    metadata: reg.metadata,
    openapi: reg.openapi,
    // polls' registry types `mount` as `(app: Hono) => void`, but the bridge
    // invokes it as `(app, mountCtx?)`. Widen here to receive the MountContext.
    mount: ((app: Hono, mountCtx?: MountContext) => {
      const router = honoAdapter(app);
      reg.mount!(router, mountCtx ?? { backend: { handlers: {} }, config: fallbackConfig });
    }) as (app: Hono) => void,
  });
}
