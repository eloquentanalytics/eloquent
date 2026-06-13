/**
 * ServiceModule for the surfaces service (spec/website.md §ServiceModule
 * contract, spec/SPEC.md §deployable_contract).
 *
 * The monorepo's root composition root loads this default export and calls
 * createApp(process.env) to mount the catalog deployment.
 *
 * When `SURFACES_DATABASE_URL` is set, createApp opens a live Postgres
 * connection to the surfaces.* catalog, wires the persisted catalog store, and
 * the site serves + self-registers against it. When unset, the site boots
 * against the in-process registry (the migration-window fallback) — it does NOT
 * hard-crash on a missing database.
 */

import type { Hono } from "hono";
import { createSurfacesApp } from "./app.js";
import { parseEnv, toSurfacesConfig } from "./config.js";
import { createCatalogStore } from "./catalog/data.js";
import { createCatalogConnection } from "./catalog/sql-adapter.js";
import { createLogger } from "./logger.js";
import { resolveSurfacesDistributionDirs } from "./web/mount.js";
import type { CatalogStore } from "./catalog/data.js";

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
    const logger = createLogger({ service: "surfaces" });

    // Live catalog store — only when a database URL is configured. A failed
    // connection is logged and the site falls back to the in-process registry
    // rather than refusing to boot (catalog freshness degrades, availability
    // does not — boot_registration posture).
    let catalogStore: CatalogStore | undefined;
    if (envConfig.databaseUrl) {
      try {
        const conn = await createCatalogConnection(envConfig.databaseUrl);
        catalogStore = createCatalogStore(conn.sql);
        logger.info({ msg: "surfaces_catalog_connected" });
      } catch (err) {
        logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "surfaces_catalog_connect_failed_falling_back_to_registry",
        );
      }
    }

    return createSurfacesApp(config, {
      distributionDirs,
      logger,
      ...(catalogStore ? { catalogStore } : {}),
    });
  },
};

export default service;
