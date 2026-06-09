/**
 * ServiceModule for the surfaces service (spec/website.md §ServiceModule
 * contract, spec/SPEC.md §deployable_contract).
 *
 * The monorepo's root composition root loads this default export and calls
 * createApp(process.env) to mount the catalog deployment.
 */

import type { Hono } from "hono";
import { createSurfacesApp } from "./app.js";
import { parseEnv, toSurfacesConfig } from "./config.js";
import { resolveSurfacesDistributionDirs } from "./web/mount.js";

export interface ServiceModule {
  name: "surfaces";
  createApp(env: NodeJS.ProcessEnv): Promise<Hono>;
}

const service: ServiceModule = {
  name: "surfaces" as const,

  async createApp(env: NodeJS.ProcessEnv): Promise<Hono> {
    const envConfig = parseEnv(env);
    const config = toSurfacesConfig(envConfig);
    const distributionDirs = resolveSurfacesDistributionDirs();
    return createSurfacesApp(config, { distributionDirs });
  },
};

export default service;
