/**
 * ServiceModule for the models service (SPEC §1, §14).
 *
 * Validates env, creates DB, runs schema, builds account client,
 * creates app, mounts web surfaces.
 */

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Hono } from "hono";
import postgres from "postgres";
import { AccountClient } from "eloquentsurfaces/auth";
import { createLogger } from "eloquentsurfaces/logger";
import { createModelsApp } from "./app.js";
import { ensureSchema } from "./schema.js";

export interface ServiceModule {
  name: "models";
  createApp(env: NodeJS.ProcessEnv): Promise<Hono>;
}

const service: ServiceModule = {
  name: "models" as const,

  async createApp(env: NodeJS.ProcessEnv): Promise<Hono> {
    const databaseUrl = env.DATABASE_URL;
    if (!databaseUrl) throw new Error("Missing DATABASE_URL");

    const accountBaseUrl = env.ACCOUNT_BASE_URL;
    if (!accountBaseUrl) throw new Error("Missing ACCOUNT_BASE_URL");

    const accountApiKey = env.ACCOUNT_API_KEY;
    if (!accountApiKey) throw new Error("Missing ACCOUNT_API_KEY");

    const eloquentApiKey = env.ELOQUENT_API_KEY;
    if (!eloquentApiKey) throw new Error("Missing ELOQUENT_API_KEY");

    const auth0Domain = env.AUTH0_DOMAIN;
    if (!auth0Domain) throw new Error("Missing AUTH0_DOMAIN");

    const auth0ClientId = env.AUTH0_CLIENT_ID;
    if (!auth0ClientId) throw new Error("Missing AUTH0_CLIENT_ID");

    const auth0ClientSecret = env.AUTH0_CLIENT_SECRET;
    if (!auth0ClientSecret) throw new Error("Missing AUTH0_CLIENT_SECRET");

    const auth0Secret = env.AUTH0_SECRET;
    if (!auth0Secret) throw new Error("Missing AUTH0_SECRET");

    const appBaseUrl = env.APP_BASE_URL ?? `http://localhost:${env.PORT ?? "3000"}`;
    const nodeEnv = env.NODE_ENV ?? "development";
    const secureCookies = nodeEnv === "production";

    // Optional HMAC layer for gated account writes (SPEC §1.2, §3).
    // Without it, worker provision/decommission 502 and key touches are
    // skipped; bearer auth is unaffected.
    const accountInternalSecret = env.ACCOUNT_INTERNAL_SECRET;

    const sql = postgres(databaseUrl);

    await ensureSchema(sql);

    const logger = createLogger({ service: "models" });

    const accountClient = new AccountClient({
      baseUrl: accountBaseUrl,
      apiKey: accountApiKey,
      ...(accountInternalSecret ? { internalSecret: accountInternalSecret } : {}),
      logger,
    });

    const app = createModelsApp({
      db: sql,
      accountClient,
      accountBaseUrl,
      appBaseUrl,
      nodeEnv,
      eloquentApiKey,
      auth0Domain,
      auth0ClientId,
      auth0ClientSecret,
      auth0Secret,
      secureCookies,
      logger,
    });

    // Mount web surfaces if built distributions exist
    const webRoot = join(dirname(fileURLToPath(import.meta.url)), "web");
    try {
      const { mountModelsWeb } = await import("./web/mount.js");
      mountModelsWeb(app, {
        baseUrl: appBaseUrl,
        serviceName: "Eloquent Models",
        distributionDirs: {
          agent: join(webRoot, "agent"),
        },
        humanWebDir: join(webRoot, "human"),
      });
    } catch {
      console.warn("models: web surfaces not mounted (distributions not found)");
    }

    // Attach cleanup to process signals
    const cleanup = () => {
      sql.end().catch(() => {});
    };
    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);

    return app;
  },
};

export default service;
