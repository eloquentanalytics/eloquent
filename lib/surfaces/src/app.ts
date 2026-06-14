/**
 * createSurfacesApp — the deployable Hono factory for the surfaces catalog
 * service. Registers every builtin surface plus the siteToolInvocationSurface,
 * wires the catalog backend (list_surfaces + get_surface), and delegates the
 * human SPA + static-asset mounting to registerSurfacesWebSurfaces.
 *
 * Two modes, chosen by whether a live catalog store is supplied:
 *   - **No store (in-process / migration fallback):** the catalog read tools
 *     serve from this process's in-memory registry (createSurfacesBackend), and
 *     the agent homepage renders from the registry. This is the default and what
 *     the offline test suite exercises.
 *   - **Live store wired:** the catalog read tools (list_surfaces / get_surface /
 *     list_modifiers) serve from the PERSISTED surfaces.* catalog, the agent
 *     homepage renders the cross-service catalog projection, and the site
 *     self-registers its own fleet on boot (fire-and-retry, non-blocking).
 *
 * The ServiceModule (src/service.ts) wraps this with env parsing and, when
 * SURFACES_DATABASE_URL is set, builds the live store and passes it here.
 */

import { Hono } from "hono";
import { honoAdapter } from "./adapters/hono.js";
import { loadDistributions, type DistributionDirs } from "./adapters/static.js";
import { mountAll, registerSurface, resetSurfaces } from "./registry.js";
import { builtinSurfaces } from "./surfaces/index.js";
import { siteToolInvocationSurface } from "./surfaces/site_tool_invocation.js";
import { siteCatalogModifiersSurface } from "./surfaces/site_catalog_modifiers.js";
import { defaultSink } from "./telemetry.js";
import { createSurfacesBackend } from "./backend.js";
import { createCatalogBackend } from "./catalog/tools.js";
import { registerSelfCatalog } from "./catalog/boot.js";
import { renderCatalogAgentHomepage } from "./catalog/homepage.js";
import type { CatalogStore } from "./catalog/data.js";
import { renderAgentHomepage, renderHumanHomepage } from "./homepage.js";
import { registerSurfacesWebSurfaces } from "./web/mount.js";
import type { Backend, Principal, SurfacesConfig, TelemetrySink } from "./types.js";
import type { Logger } from "./logger.js";

export interface SurfacesAppOptions {
  telemetry?: TelemetrySink;
  /**
   * Prebuilt front-end dirs. When provided, the matching distribution's
   * index.html is served at `/` (agent vs human chosen by the agent_homepage
   * surface) and its assets are served under /_agent and /_human. The render
   * functions in homepage.ts stay as the fallback when a dir is missing.
   */
  distributionDirs?: DistributionDirs;
  /**
   * Live persisted catalog store. When supplied, the catalog read tools and the
   * agent homepage serve from the surfaces.* schema and the site self-registers
   * its fleet on boot. When omitted, the in-process registry path is used.
   */
  catalogStore?: CatalogStore;
  /** Shared logger for boot-registration telemetry. */
  logger?: Logger;
}

export function createSurfacesApp(config: SurfacesConfig, opts: SurfacesAppOptions = {}): Hono {
  // Start from a clean registry so repeated calls (tests, restarts) are safe.
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(siteToolInvocationSurface);

  const store = opts.catalogStore;
  // The catalog modifiers endpoint only resolves against the live catalog
  // backend (the registry backend has no list_modifiers handler), so it is
  // registered only when a store is wired.
  if (store) registerSurface(siteCatalogModifiersSurface);

  const distributions = opts.distributionDirs ? loadDistributions(opts.distributionDirs) : {};

  // Resolution at `/`: prebuilt distribution -> catalog projection (store) ->
  // override fn -> stock renderer. Overrides remain the fallback for any view
  // whose dir is absent; catalogHomepage is the live-store agent projection.
  const configWithContent: SurfacesConfig = {
    ...config,
    distributions: { ...config.distributions, ...distributions },
    overrides: {
      ...config.overrides,
      agent_homepage: renderAgentHomepage,
      human_homepage: renderHumanHomepage,
    },
    ...(store
      ? {
          catalogHomepage: (fingerprint: string | undefined) =>
            renderCatalogAgentHomepage(store, config, fingerprint),
        }
      : {}),
  };

  const app = new Hono();

  // Backend: the persisted catalog backend when a store is wired (reads +
  // mutates served from surfaces.*), else the in-process registry backend.
  const backend: Backend = store ? createCatalogBackend(store) : createSurfacesBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: configWithContent,
    telemetry: opts.telemetry ?? defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
    ...(opts.logger ? { logger: opts.logger } : {}),
  });

  registerSurfacesWebSurfaces(app, {
    distributionDirs: opts.distributionDirs,
    distributions,
    humanFallbackHtml: renderHumanHomepage(configWithContent),
  });

  // Boot self-registration (Part 2 boot_registration): upsert the site's own
  // fleet into the persisted catalog. Fire-and-retry, NON-BLOCKING — never
  // awaited, never a boot gate. Only when a live store is wired.
  if (store) {
    const fleet = [...builtinSurfaces, siteToolInvocationSurface, siteCatalogModifiersSurface];
    void registerSelfCatalog(store, fleet, {
      service: "surfaces",
      ...(opts.logger ? { logger: opts.logger } : {}),
    });
  }

  return app;
}
