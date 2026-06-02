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
import type { Principal, SurfacesConfig, TelemetrySink } from "eloquentsurfaces";
import { createSiteBackend } from "./backend.js";
import { renderAgentHomepage, renderHumanHomepage } from "./homepage.js";
import { siteToolInvocationSurface } from "./surfaces/site_tool_invocation.js";

export interface SiteAppOptions {
  telemetry?: TelemetrySink;
}

export function createSiteApp(config: SurfacesConfig, opts: SiteAppOptions = {}): Hono {
  // Start from a clean registry so repeated calls (tests, restarts) are safe.
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(siteToolInvocationSurface);

  // Inject homepage overrides so the builtin agent_homepage / human_homepage
  // surfaces render site-specific content instead of stock descriptions.
  const configWithOverrides: SurfacesConfig = {
    ...config,
    overrides: {
      ...config.overrides,
      agent_homepage: renderAgentHomepage,
      human_homepage: renderHumanHomepage,
    },
  };

  const app = new Hono();

  const backend = createSiteBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: configWithOverrides,
    telemetry: opts.telemetry ?? defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });

  return app;
}
