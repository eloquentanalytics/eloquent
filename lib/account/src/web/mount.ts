/**
 * mountAccountWeb — bolts the two browser-facing web surfaces onto the account
 * Hono app using eloquentsurfaces. The account service does NOT re-implement any
 * discovery, catalog, homepage-view, or static-serving logic; all of that is
 * imported from the library (SPEC §13.1). This module only:
 *
 *   1. registers the library's builtin surfaces,
 *   2. supplies the account ServiceProfile + the two prebuilt distributions,
 *   3. serves the distribution assets under /_agent and /_human,
 *   4. adds the /agents alias -> /?view=agent (SPEC §13.3).
 *
 * Mounting is additive: the homepage (GET /) and discovery endpoints live on
 * paths the account JSON API never claims, so the API contract (§6) is intact.
 */

import type { Hono } from "hono";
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
import type { Backend, Principal, SurfacesConfig, TelemetrySink } from "eloquentsurfaces";
import { accountServiceProfile } from "./profile.js";

export interface AccountWebOptions {
  /** Canonical origin used in discovery output (llms.txt, sitemap, cards). */
  baseUrl: string;
  /** Override the service name shown in homepages/cards. */
  serviceName?: string;
  /** Built front-end dirs: web/agent and web/human. */
  distributionDirs: DistributionDirs;
  telemetry?: TelemetrySink;
}

/**
 * No tool handlers are needed: every builtin surface is a document or
 * pass-through surface (none reference a tool by name). The account JSON API
 * (SPEC §6) is what the web apps actually call.
 */
const EMPTY_BACKEND: Backend = { handlers: {} };

export function mountAccountWeb(app: Hono, opts: AccountWebOptions): void {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);

  const distributions = loadDistributions(opts.distributionDirs);

  const config: SurfacesConfig = {
    serviceName: opts.serviceName ?? "Eloquent Account",
    baseUrl: opts.baseUrl,
    serviceProfile: accountServiceProfile,
    distributions,
  };

  // /agents -> the agent view of the homepage. This is the stable, advertised
  // pointer the human page steers automation toward (SPEC §13.3).
  app.get("/agents", (c) => c.redirect("/?view=agent", 302));

  // Serve the namespaced SPA assets (/_agent/*, /_human/*).
  mountDistributionAssets(app, opts.distributionDirs);

  mountAll(honoAdapter(app), {
    backend: EMPTY_BACKEND,
    config,
    telemetry: opts.telemetry ?? defaultSink,
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });
}
