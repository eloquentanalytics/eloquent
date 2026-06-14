/**
 * polls' interaction-surface registry — now a BRIDGE onto the neutral
 * `eloquentsurfaces` registry (debulk_4 #2). See spec/SPEC.md §7a.
 *
 * Storage, listing, OpenAPI collection, and markdown generation DELEGATE to the
 * neutral registry, which becomes the catalog source of truth. The ~43 surface
 * modules under `src/surfaces/*_surface.ts` are untouched: they keep calling
 * `registerSurface({ metadata, openapi?, mount? })` with a Hono-coupled
 * `mount(app: Hono)`. The neutral registry cannot carry that Hono mount (its
 * own `mountAll` expects neutral `RequestContext` handlers), so the Hono mount
 * is stashed in a polls-local map and replayed by `mountAllSurfaces` through the
 * unchanged activation proxy. Telemetry shape is preserved by construction: the
 * same `src/lib/surface-events.ts` middleware emits the same event on the same
 * mount path — the neutral tracer is NOT in the polls request path.
 *
 * Porting the modules onto the neutral SurfaceRouter/RequestContext (so polls
 * can mount via eloquentsurfaces' own mountAll) is the later b1/b2/b3 work.
 */

import type { Hono, MiddlewareHandler } from "hono";
import {
  registerSurface as neutralRegisterSurface,
  listSurfaces as neutralListSurfaces,
  collectOpenApiPaths as neutralCollectOpenApiPaths,
  generateSurfacesMarkdown as neutralGenerateSurfacesMarkdown,
} from "eloquentsurfaces";
import type {
  MountContext,
  SurfacesConfig,
  SurfaceMetadata as NeutralSurfaceMetadata,
  SurfaceUserType as NeutralSurfaceUserType,
} from "eloquentsurfaces";
import { createSurfaceActivationMiddleware } from "../lib/surface-events.js";

/**
 * Re-export the canonical metadata types from the neutral registry so polls'
 * surface modules and `surface-events.ts` keep importing them from
 * `./registry.js` while sharing the single platform-owned definition. The
 * shapes are identical (same fields), so this is a transparent unification.
 */
export type SurfaceUserType = NeutralSurfaceUserType;
export type SurfaceMetadata = NeutralSurfaceMetadata;

/**
 * polls' Hono-coupled registration shape. This stays polls-local: the neutral
 * `SurfaceRegistration.mount` is `(router: SurfaceRouter, ctx) => void` over a
 * neutral RequestContext, whereas polls' modules supply `mount(app: Hono)`.
 * Until the modules are ported (b1/b2/b3) the Hono mount cannot live on the
 * neutral registration, so polls keeps this type and stashes the mount locally.
 */
export interface SurfaceRegistration {
  metadata: SurfaceMetadata;
  mount?: (app: Hono) => void;
  openapi?: Record<string, object>;
}

/**
 * Polls-local map of the Hono mount closures, keyed by pattern_id. The neutral
 * registry holds metadata + openapi (the catalog source of truth); this map
 * holds the part the neutral registry cannot carry (the Hono mount) so
 * `mountAllSurfaces` can replay it through the activation proxy.
 */
const mountMap = new Map<string, NonNullable<SurfaceRegistration["mount"]>>();

/**
 * Register a surface. Metadata + openapi delegate to the neutral registry;
 * the Hono mount is stashed locally for `mountAllSurfaces`. Duplicate
 * pattern_id overwrites when VITEST is set (so `vi.resetModules()` can reload
 * the app graph) and throws otherwise — same semantics as before, and the
 * neutral registry enforces the same VITEST-gated guard.
 */
export function registerSurface(reg: SurfaceRegistration): void {
  const id = reg.metadata.pattern_id;
  if (mountMap.has(id) && !process.env.VITEST) {
    throw new Error(`Surface already registered: ${id}`);
  }
  // Delegate metadata + openapi to the neutral registry (catalog source of
  // truth). The Hono `mount` is intentionally NOT forwarded: the neutral
  // registry's mountAll would try to call it as a neutral handler. polls mounts
  // it itself via mountAllSurfaces.
  neutralRegisterSurface({ metadata: reg.metadata, openapi: reg.openapi });
  if (reg.mount) {
    mountMap.set(id, reg.mount);
  } else {
    // Keep the local membership view in lockstep with the neutral registry even
    // for mount-less (declaration-only / metadata-only) surfaces.
    mountMap.delete(id);
  }
}

/** Delegates to the neutral registry — the catalog source of truth. */
export function listSurfaces(): SurfaceMetadata[] {
  return neutralListSurfaces();
}

/** Delegates to the neutral registry. */
export function collectOpenApiPaths(): Record<string, object> {
  return neutralCollectOpenApiPaths();
}

/**
 * Delegates to the neutral registry, passing polls' service name so the rendered
 * "Eloquent Poll exposes N interaction surfaces" line is byte-identical to the
 * pre-bridge output.
 */
export function generateSurfacesMarkdown(): string {
  return neutralGenerateSurfacesMarkdown("Eloquent Poll");
}

/**
 * Create a proxy around a Hono app that prepends activation middleware to every
 * route handler registered through it. This ensures each surface's routes emit
 * activation events without leaking middleware to other surfaces.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function createActivationProxy(target: Hono, mw: MiddlewareHandler): Hono {
  const HTTP_METHODS = new Set(["get", "post", "put", "delete", "patch", "options"]);

  return new Proxy(target, {
    get(obj: any, prop: string | symbol) {
      if (typeof prop === "string" && HTTP_METHODS.has(prop)) {
        return (path: string, ...handlers: any[]) => {
          return obj[prop](path, mw, ...handlers);
        };
      }

      if (prop === "route") {
        return (basePath: string, subApp: any) => {
          // Re-register each sub-app route on the main app with activation middleware.
          // Skip method "ALL" entries (middleware from use()) to avoid double-firing.
          const routes = subApp.routes as Array<{ method: string; path: string; handler: any }>;
          const seen = new Set<string>();
          for (const r of routes) {
            const fullPath = basePath === "/" ? r.path : basePath.replace(/\/$/, "") + r.path;
            const key = `${r.method}:${fullPath}`;
            if (r.method !== "ALL" && !seen.has(key)) {
              seen.add(key);
              obj.on(r.method, fullPath, mw);
            }
            obj.on(r.method, fullPath, r.handler);
          }
          return obj;
        };
      }

      return obj[prop];
    },
  }) as Hono;
}

/**
 * Mount every registered surface onto the Hono app, wrapping each surface's
 * routes with its activation middleware.
 *
 * `config` is the neutral `SurfacesConfig` (baseUrl, serviceName, humanAppPath,
 * …). It is threaded into each surface's `mount` as a `MountContext` so a ported
 * module can read `cfg.baseUrl` instead of importing polls' `config` singleton.
 * The current Hono-coupled modules take `mount(app)` only and ignore the second
 * argument — passing it is forward-compatible and a no-op for them.
 */
export function mountAllSurfaces(app: Hono, config?: SurfacesConfig): void {
  // Catalog endpoint — served from the (now delegated) neutral registry.
  app.get("/api/surfaces", (c) => {
    return c.json(listSurfaces());
  });

  const mountCtx: MountContext | undefined = config ? { backend: { handlers: {} }, config } : undefined;

  // Replay each surface's Hono mount, wrapped with activation logging. We look
  // up metadata from the neutral catalog (source of truth) and the Hono mount
  // from the polls-local map, keeping the two views in lockstep.
  for (const meta of neutralListSurfaces()) {
    const mount = mountMap.get(meta.pattern_id);
    if (!mount) continue;
    const proxy = createActivationProxy(app, createSurfaceActivationMiddleware(meta));
    // The Hono-coupled modules accept `mount(app)`; pass the MountContext as an
    // optional second arg for forward compatibility with the later module port.
    (mount as (app: Hono, ctx?: MountContext) => void)(proxy, mountCtx);
  }
}
