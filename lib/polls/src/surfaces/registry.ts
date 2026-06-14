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
  resetSurfaces as neutralResetSurfaces,
} from "eloquentsurfaces";
import type {
  MountContext,
  SurfacesConfig,
  SurfaceMetadata as NeutralSurfaceMetadata,
  SurfaceUserType as NeutralSurfaceUserType,
  SurfaceRegistration as NeutralSurfaceRegistration,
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
 * Re-export the neutral SurfaceRegistration as polls' canonical registration
 * type (single source of truth). Cat-A/E metadata-only modules export objects
 * typed as this same neutral type and pass them directly to `registerSurface`.
 */
export type SurfaceRegistration = NeutralSurfaceRegistration;

/**
 * Polls-internal Hono-coupled registration shape used by Cat-B/C/D modules
 * that self-register with a `mount(app: Hono)` closure. The neutral
 * `SurfaceRegistration.mount` is `(router: SurfaceRouter, ctx) => void` over a
 * neutral RequestContext, whereas polls' self-registering modules supply
 * `mount(app: Hono)`. Until those modules are ported (b1/b2/b3) the Hono
 * mount cannot live on the neutral registration — it is stashed locally in
 * `mountMap` and replayed by `mountAllSurfaces` through the activation proxy.
 */
export interface HonoSurfaceRegistration {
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
const mountMap = new Map<string, NonNullable<HonoSurfaceRegistration["mount"]>>();

/**
 * Polls-local snapshot of every full registration (metadata + openapi + Hono
 * mount) keyed by pattern_id, captured as `registerSurface` is called. The
 * neutral registry carries metadata + openapi and the `mountMap` carries the
 * Hono mount, but neither alone can be replayed in a chosen order. This snapshot
 * holds the complete record so `applyCanonicalOrder` can reset the neutral
 * registry and replay registrations in an explicit sequence — needed because the
 * catalog (`/api/surfaces`, `llms.txt`, OpenAPI) is rendered in neutral-registry
 * insertion order, and some surfaces self-register at import time (fixing their
 * insertion slot) while others are registered explicitly from `index.ts`.
 */
const registrations = new Map<string, SurfaceRegistration | HonoSurfaceRegistration>();

/**
 * Register a surface. Metadata + openapi delegate to the neutral registry;
 * the Hono mount is stashed locally for `mountAllSurfaces`. Duplicate
 * pattern_id overwrites when VITEST is set (so `vi.resetModules()` can reload
 * the app graph) and throws otherwise — same semantics as before, and the
 * neutral registry enforces the same VITEST-gated guard.
 *
 * Accepts both the neutral `SurfaceRegistration` (Cat-A/E metadata-only modules
 * that have no Hono mount) and the polls-internal `HonoSurfaceRegistration`
 * (Cat-B/C/D self-registering modules that carry a `mount(app: Hono)` closure).
 */
export function registerSurface(reg: SurfaceRegistration | HonoSurfaceRegistration): void {
  const id = reg.metadata.pattern_id;
  if (mountMap.has(id) && !process.env.VITEST) {
    throw new Error(`Surface already registered: ${id}`);
  }
  // Snapshot the full record so the registration can be replayed in a chosen
  // order by `applyCanonicalOrder`.
  registrations.set(id, reg);
  // Delegate metadata + openapi to the neutral registry (catalog source of
  // truth). The Hono `mount` is intentionally NOT forwarded: the neutral
  // registry's mountAll would try to call it as a neutral handler. polls mounts
  // it itself via mountAllSurfaces.
  neutralRegisterSurface({ metadata: reg.metadata, openapi: reg.openapi });
  if (reg.mount) {
    // Cast to the Hono-coupled signature. At runtime only Cat-B/C/D modules
    // supply a mount, and those always pass `(app: Hono) => void`. Cat-A/E
    // neutral registrations never carry a mount so this branch is unreachable
    // for them. The cast is safe because the neutral registration type defines
    // mount as optional and the Cat-A/E modules do not set it.
    mountMap.set(id, reg.mount as (app: Hono) => void);
  } else {
    // Keep the local membership view in lockstep with the neutral registry even
    // for mount-less (declaration-only / metadata-only) surfaces.
    mountMap.delete(id);
  }
}

/**
 * Rebuild the neutral registry (and the polls-local `mountMap`) so that
 * registrations are ordered exactly as `orderedIds` lists them. The catalog
 * surfaces (`/api/surfaces`, `llms.txt`, OpenAPI) render in neutral-registry
 * insertion order; this lets `index.ts` pin that order to a single canonical
 * sequence regardless of whether a surface self-registered at import time or was
 * registered explicitly. Pure reordering — the registered set, metadata,
 * openapi, and Hono mounts are unchanged.
 *
 * Any `orderedIds` entry that was never registered is skipped; any registered
 * surface absent from `orderedIds` is appended afterwards in its original
 * registration order so nothing is silently dropped.
 */
export function applyCanonicalOrder(orderedIds: string[]): void {
  const seen = new Set<string>();
  const sequence: string[] = [];
  for (const id of orderedIds) {
    if (registrations.has(id) && !seen.has(id)) {
      seen.add(id);
      sequence.push(id);
    }
  }
  for (const id of registrations.keys()) {
    if (!seen.has(id)) {
      seen.add(id);
      sequence.push(id);
    }
  }

  neutralResetSurfaces();
  mountMap.clear();
  for (const id of sequence) {
    const reg = registrations.get(id)!;
    neutralRegisterSurface({ metadata: reg.metadata, openapi: reg.openapi });
    if (reg.mount) {
      mountMap.set(id, reg.mount as (app: Hono) => void);
    }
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
