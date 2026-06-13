/**
 * Env parsing for the surfaces ServiceModule. Validates and normalizes the
 * environment variables surfaces depends on at startup.
 */

import type { SurfacesConfig } from "./types.js";

export interface SurfacesEnvConfig {
  port: number;
  baseUrl: string;
  serviceName: string;
  contact: string;
  /**
   * Connection string for the persisted `surfaces.*` catalog. OPTIONAL: when
   * unset the site boots against the in-process registry (the migration-window
   * fallback per `boot_registration`); when set, the catalog read tools, the
   * homepage, and boot self-registration run against the live store.
   */
  databaseUrl?: string;
}

const DEFAULT_SERVICE_NAME = "Eloquent Surfaces";
const DEFAULT_CONTACT = "ops@eloquentanalytics.com";

export function parseEnv(env: NodeJS.ProcessEnv): SurfacesEnvConfig {
  const port = Number(env.PORT ?? 3000);
  const baseUrl = env.BASE_URL ?? `http://localhost:${port}`;
  const serviceName = env.SERVICE_NAME ?? DEFAULT_SERVICE_NAME;
  const contact = env.CONTACT ?? DEFAULT_CONTACT;
  // Empty string is treated as unset so a blank env var doesn't crash pg.
  const rawDbUrl = env.SURFACES_DATABASE_URL?.trim();
  const databaseUrl = rawDbUrl ? rawDbUrl : undefined;
  return { port, baseUrl, serviceName, contact, ...(databaseUrl ? { databaseUrl } : {}) };
}

export function toSurfacesConfig(env: SurfacesEnvConfig): SurfacesConfig {
  return {
    serviceName: env.serviceName,
    baseUrl: env.baseUrl,
    contact: env.contact,
  };
}
