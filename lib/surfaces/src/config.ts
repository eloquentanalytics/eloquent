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
}

const DEFAULT_SERVICE_NAME = "Eloquent Surfaces";
const DEFAULT_CONTACT = "ops@eloquentanalytics.com";

export function parseEnv(env: NodeJS.ProcessEnv): SurfacesEnvConfig {
  const port = Number(env.PORT ?? 3000);
  const baseUrl = env.BASE_URL ?? `http://localhost:${port}`;
  const serviceName = env.SERVICE_NAME ?? DEFAULT_SERVICE_NAME;
  const contact = env.CONTACT ?? DEFAULT_CONTACT;
  return { port, baseUrl, serviceName, contact };
}

export function toSurfacesConfig(env: SurfacesEnvConfig): SurfacesConfig {
  return {
    serviceName: env.serviceName,
    baseUrl: env.baseUrl,
    contact: env.contact,
  };
}
