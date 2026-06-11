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
import { lookupServiceProfile } from "./profile.js";

export interface LookupWebOptions {
  baseUrl: string;
  serviceName?: string;
  distributionDirs: DistributionDirs;
  humanWebDir?: string;
  telemetry?: TelemetrySink;
}

const EMPTY_BACKEND: Backend = { handlers: {} };

export function mountLookupWeb(app: Hono, opts: LookupWebOptions): void {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);

  const agentOnlyDirs: DistributionDirs = { agent: opts.distributionDirs.agent };
  const distributions = loadDistributions(agentOnlyDirs);

  const config: SurfacesConfig = {
    serviceName: opts.serviceName ?? "Eloquent Lookup",
    baseUrl: opts.baseUrl,
    serviceProfile: lookupServiceProfile,
    distributions,
    humanAppPath: "/app",
  };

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

  mountDistributionAssets(app, agentOnlyDirs);

  mountAll(honoAdapter(app), {
    backend: EMPTY_BACKEND,
    config,
    telemetry: opts.telemetry ?? defaultSink,
    resolvePrincipal: (c) => Promise.resolve(principalFromAuth(c)),
  });
}
