/**
 * Polls-local adapter that builds a Category-B "document" surface from the
 * shared `documentSurface` factory in `eloquentsurfaces` (debulk_4 #3) into the
 * polls-internal `HonoSurfaceRegistration` shape (debulk_4 #9).
 *
 * The factory produces a framework-NEUTRAL `SurfaceRegistration` whose
 * `mount(router, mountCtx)` runs against a `SurfaceRouter` + neutral
 * `RequestContext`. polls' registry bridge (see `registry.ts`) mounts surfaces
 * as Hono closures replayed through the activation proxy, so this helper bridges
 * the two: it wraps the neutral mount in a `mount(app: Hono)` closure that hands
 * it a `SurfaceRouter` backed by the proxied Hono app via `honoAdapter`,
 * threading the `MountContext` the bridge passes (so body builders read
 * `cfg.baseUrl` instead of polls' `config` singleton).
 *
 * Document surfaces no longer self-register at import time: each module now does
 * `export const xxxSurface = documentSurfaceRegistration({...})` and `index.ts`
 * gathers them into the single explicit registration array alongside the
 * metadata-only and custom-route surfaces — so NOTHING self-registers on import.
 * The returned registration object is byte-identical to what the old
 * self-registering path passed to `registerSurface`: same body, same
 * `Content-Type` (the adapter's `text()` preserves a pre-set Content-Type
 * verbatim, including the charset casing Hono emits), same `Cache-Control` (or
 * its absence when `cacheControl: null`), same OpenAPI fragment (passed through
 * verbatim as the exact paths map), same `pattern_id`, and the same surface
 * activation event (routes still register through the activation proxy).
 */

import type { Hono } from "hono";
import { documentSurface } from "eloquentsurfaces";
import type { DocumentSurfaceSpec, MountContext, SurfacesConfig } from "eloquentsurfaces";
import { honoAdapter } from "eloquentsurfaces/hono";
import type { HonoSurfaceRegistration } from "./registry.js";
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
 * Build a document surface from `spec` into a polls `HonoSurfaceRegistration`.
 * The neutral mount is wrapped so its routes replay against the proxied Hono app
 * and still flow through the activation middleware. The `MountContext` the bridge
 * passes as the second argument carries the live `SurfacesConfig`.
 *
 * Returns the registration object; `index.ts` is responsible for registering it
 * (via `registerSurface`) so the document surfaces no longer self-register.
 */
export function documentSurfaceRegistration(spec: DocumentSurfaceSpec): HonoSurfaceRegistration {
  const reg = documentSurface(spec);
  return {
    metadata: reg.metadata,
    openapi: reg.openapi,
    // polls' registry types `mount` as `(app: Hono) => void`, but the bridge
    // invokes it as `(app, mountCtx?)`. Widen here to receive the MountContext.
    mount: ((app: Hono, mountCtx?: MountContext) => {
      const router = honoAdapter(app);
      reg.mount!(router, mountCtx ?? { backend: { handlers: {} }, config: fallbackConfig });
    }) as (app: Hono) => void,
  };
}
