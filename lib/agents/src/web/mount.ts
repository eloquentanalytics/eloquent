/**
 * mountAgentsWeb — bolts the two browser-facing web surfaces onto the agents
 * Hono app using eloquentsurfaces (SPEC §9, §11).
 *
 * Three-face routing:
 *   - GET /         agent console + discovery (eloquentsurfaces)
 *   - GET /api/*    JSON API (mounted by createAgentsApp)
 *   - GET /app/*    human dashboard (static files)
 */

import { relative } from "node:path";
import type { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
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
import type { Backend, SurfacesConfig, TelemetrySink } from "eloquentsurfaces";
import { principalFromAuth } from "eloquentsurfaces/auth";
import { agentsServiceProfile } from "./profile.js";

export interface AgentsWebOptions {
  /** Canonical origin used in discovery output. */
  baseUrl: string;
  /** Override the service name shown in homepages/cards. */
  serviceName?: string;
  /** Built front-end dirs. Only the agent dist is loaded. */
  distributionDirs: DistributionDirs;
  /** Absolute path to the built human SPA directory. */
  humanWebDir?: string;
  telemetry?: TelemetrySink;
}

const EMPTY_BACKEND: Backend = { handlers: {} };

export function mountAgentsWeb(app: Hono, opts: AgentsWebOptions): void {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);

  const agentOnlyDirs: DistributionDirs = { agent: opts.distributionDirs.agent };
  const distributions = loadDistributions(agentOnlyDirs);

  const config: SurfacesConfig = {
    serviceName: opts.serviceName ?? "Eloquent Agents",
    baseUrl: opts.baseUrl,
    serviceProfile: agentsServiceProfile,
    distributions,
    humanAppPath: "/app",
  };

  // Human SPA at /app/*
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

  // Agent distribution assets
  mountDistributionAssets(app, agentOnlyDirs);

  mountAll(honoAdapter(app), {
    backend: EMPTY_BACKEND,
    config,
    telemetry: opts.telemetry ?? defaultSink,
    resolvePrincipal: (c) => Promise.resolve(principalFromAuth(c)),
  });
}
