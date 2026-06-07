/**
 * registerAccountWebSurfaces — registers the browser-facing web surfaces with
 * eloquentsurfaces and arranges static-asset serving for the prebuilt agent
 * + human distributions. The account service does NOT re-implement any
 * discovery, catalog, homepage-view, or static-serving logic; all of that is
 * imported from the library (SPEC §13.1). This module:
 *
 *   1. registers the library's builtin (web-only) surfaces,
 *   2. builds the SurfacesConfig that `createAccountApp` threads into the
 *      single `mountAll` call (so x402 + web surfaces share one mount pass),
 *   3. serves the agent distribution assets under `/_agent`,
 *   4. mounts the human SPA at `/app/*` (via @hono/node-server/serve-static).
 *
 * The actual `mountAll` happens in `createAccountApp` — this module is
 * mount-time setup, not the mount itself.
 *
 * Three-face routing (dev/SERVICE_ACTIVATION.md):
 *   - GET /         agent console + discovery (eloquentsurfaces, no UA sniff)
 *   - GET /api/*    JSON API (mounted by createAccountApp, unchanged)
 *   - GET /app/*    human SPA (static files from <humanWebDir>)
 *
 * Mounting is additive: the homepage (GET /) and discovery endpoints live on
 * paths the account JSON API never claims, so the API contract (§6) is intact.
 */

import { relative } from "node:path";
import type { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import {
  builtinSurfaces,
  registerSurface,
} from "eloquentsurfaces";
import {
  loadDistributions,
  mountDistributionAssets,
  type DistributionDirs,
} from "eloquentsurfaces/static";
import type { SurfacesConfig, TelemetrySink } from "eloquentsurfaces";
import { accountServiceProfile } from "./profile.js";

export interface AccountWebOptions {
  /** Canonical origin used in discovery output (llms.txt, sitemap, cards). */
  baseUrl: string;
  /** Override the service name shown in homepages/cards. */
  serviceName?: string;
  /**
   * Built front-end dirs. Only the agent dist is loaded into SurfacesConfig
   * (GET / always serves the agent shell). The human dir is served as static
   * files under /app/* — see `humanWebDir` below.
   */
  distributionDirs: DistributionDirs;
  /**
   * Absolute path to the built human SPA directory (contains index.html,
   * app.js, styles.css). Served at /app/* via serveStatic. When omitted the
   * /app/* mount is skipped and only the agent face is exposed.
   */
  humanWebDir?: string;
  telemetry?: TelemetrySink;
}

/**
 * Register the web-only builtin surfaces, mount static assets, and return the
 * SurfacesConfig that the caller threads into `mountAll`. The caller is also
 * responsible for `resetSurfaces()` before any registration — see
 * `createAccountApp` — so that adding a web mount on top of the always-on x402
 * registration doesn't drop the x402 surface.
 */
export function registerAccountWebSurfaces(
  app: Hono,
  opts: AccountWebOptions,
): SurfacesConfig {
  for (const surface of builtinSurfaces) registerSurface(surface);

  // GET / only ever serves the agent shell now (humans are steered to /app),
  // so we only need the agent distribution loaded into SurfacesConfig.
  const agentOnlyDirs: DistributionDirs = { agent: opts.distributionDirs.agent };
  const distributions = loadDistributions(agentOnlyDirs);

  // Human SPA at /app/*. The static handler rewrites /app/<x> -> <x> so
  // <humanWebDir>/<x> is what gets served (e.g. GET /app/styles.css resolves
  // to <humanWebDir>/styles.css). GET /app (no slash) redirects to /app/ so
  // relative asset URLs inside index.html resolve against /app/.
  //
  // @hono/node-server's serveStatic resolves `root` relative to process.cwd()
  // and rejects absolute paths, so we relativize the (absolute) humanWebDir
  // against the current working directory before handing it off.
  if (opts.humanWebDir) {
    const humanRoot = relative(process.cwd(), opts.humanWebDir) || ".";
    app.get("/app", (c) => c.redirect("/app/", 302));
    app.use(
      "/app/*",
      serveStatic({
        root: humanRoot,
        rewriteRequestPath: (p) => p.replace(/^\/app/, ""),
      }),
    );
  }

  // Serve the namespaced agent SPA assets (/_agent/*). The /_human/* prefix
  // is intentionally NOT mounted: the human SPA lives at /app/* now.
  mountDistributionAssets(app, agentOnlyDirs);

  return {
    serviceName: opts.serviceName ?? "Eloquent Account",
    baseUrl: opts.baseUrl,
    serviceProfile: accountServiceProfile,
    distributions,
    humanAppPath: "/app",
  };
}
