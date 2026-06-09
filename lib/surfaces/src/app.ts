/**
 * createSurfacesApp — the deployable Hono factory for the surfaces catalog
 * service. Registers every builtin surface plus the siteToolInvocationSurface,
 * wires the catalog backend (list_surfaces + get_surface), serves the human
 * SPA at /app/*, and delegates all other routing to mountAll.
 *
 * The ServiceModule (src/service.ts) wraps this with env parsing.
 */

import { Hono } from "hono";
import { honoAdapter } from "./adapters/hono.js";
import {
  loadDistributions,
  mountDistributionAssets,
  type DistributionDirs,
} from "./adapters/static.js";
import { mountAll, registerSurface, resetSurfaces } from "./registry.js";
import { builtinSurfaces } from "./surfaces/index.js";
import { siteToolInvocationSurface } from "./surfaces/site_tool_invocation.js";
import { defaultSink } from "./telemetry.js";
import { createSurfacesBackend } from "./backend.js";
import { renderAgentHomepage, renderHumanHomepage } from "./homepage.js";
import type { Principal, SurfacesConfig, TelemetrySink } from "./types.js";

export interface SurfacesAppOptions {
  telemetry?: TelemetrySink;
  /**
   * Prebuilt front-end dirs. When provided, the matching distribution's
   * index.html is served at `/` (agent vs human chosen by the agent_homepage
   * surface) and its assets are served under /_agent and /_human. The render
   * functions in homepage.ts stay as the fallback when a dir is missing.
   */
  distributionDirs?: DistributionDirs;
}

export function createSurfacesApp(config: SurfacesConfig, opts: SurfacesAppOptions = {}): Hono {
  // Start from a clean registry so repeated calls (tests, restarts) are safe.
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(siteToolInvocationSurface);

  const distributions = opts.distributionDirs ? loadDistributions(opts.distributionDirs) : {};

  // Resolution at `/`: prebuilt distribution -> override fn -> stock renderer.
  // Overrides remain as the fallback for any view whose dir is absent.
  const configWithContent: SurfacesConfig = {
    ...config,
    distributions: { ...config.distributions, ...distributions },
    overrides: {
      ...config.overrides,
      agent_homepage: renderAgentHomepage,
      human_homepage: renderHumanHomepage,
    },
  };

  const app = new Hono();

  if (opts.distributionDirs) mountDistributionAssets(app, opts.distributionDirs);

  // Human shell at /app — serves the human distribution's index.html (or the
  // override renderer as fallback). Per SERVICE_ACTIVATION, /app is the
  // human-facing experience; / is the agent console.
  const humanHtml = distributions.human?.indexHtml ?? renderHumanHomepage(configWithContent);
  app.get("/app", (c) => c.redirect("/app/"));
  app.get("/app/*", (c) => c.html(humanHtml));

  const backend = createSurfacesBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: configWithContent,
    telemetry: opts.telemetry ?? defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  return app;
}
