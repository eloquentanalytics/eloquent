/**
 * createSiteApp — a deployable site that dogfoods eloquentsurfaces by exposing
 * a queryable catalog of every registered surface. Mirrors the wiring pattern
 * from src/reference/app.ts.
 */

import { Hono } from "hono";
import { honoAdapter } from "eloquentsurfaces/hono";
import {
  builtinSurfaces,
  defaultSink,
  mountAll,
  registerSurface,
  resetSurfaces,
} from "eloquentsurfaces";
import {
  loadDistributions,
  mountDistributionAssets,
  type DistributionDirs,
} from "eloquentsurfaces/static";
import type { Principal, SurfacesConfig, TelemetrySink } from "eloquentsurfaces";
import { createSiteBackend } from "./backend.js";
import { renderAgentHomepage, renderHumanHomepage } from "./homepage.js";
import { siteToolInvocationSurface } from "./surfaces/site_tool_invocation.js";

export interface SiteAppOptions {
  telemetry?: TelemetrySink;
  /**
   * Prebuilt front-end dirs. When provided, the matching distribution's
   * index.html is served at `/` (agent vs human chosen by the agent_homepage
   * surface) and its assets are served under /_agent and /_human. The render
   * functions below stay as the fallback when a dir is missing.
   */
  distributionDirs?: DistributionDirs;
}

export function createSiteApp(config: SurfacesConfig, opts: SiteAppOptions = {}): Hono {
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
  app.get("/app/*", (c) => {
    // Serve the SPA shell for all /app/* paths (client-side routing fallback).
    return c.html(humanHtml);
  });

  const backend = createSiteBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: configWithContent,
    telemetry: opts.telemetry ?? defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  return app;
}
