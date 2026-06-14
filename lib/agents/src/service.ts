/**
 * ServiceModule for the agents service (SPEC §1, §12).
 *
 * Validates env, creates DB, runs schema, builds account client,
 * builds sandbox, creates app, optionally starts scheduler.
 */

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Hono } from "hono";
import postgres from "postgres";
import { AccountClient } from "eloquentsurfaces/auth";
import { createLogger } from "eloquentsurfaces/logger";
import { createAgentsApp } from "./app.js";
import { ensureSchema } from "./schema.js";
import { createSandboxExecutor } from "./lib/sandbox.js";
import { crashRecovery, startScheduler, MutexSet } from "./lib/scheduler.js";

export interface ServiceModule {
  name: "agents";
  createApp(env: NodeJS.ProcessEnv): Promise<Hono>;
}

const service: ServiceModule = {
  name: "agents" as const,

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
    const schedulerEnabled = (env.AGENTS_SCHEDULER_ENABLED ?? "true") === "true";

    // Optional HMAC layer for gated account writes (SPEC §4.5, auth.md §6.1).
    // Without it, createHold/settleHold/releaseHold/disableSpecialist/
    // createAgentSpecialist throw synchronously and call sites return 502.
    const accountInternalSecret = env.ACCOUNT_INTERNAL_SECRET;

    const sql = postgres(databaseUrl);

    await ensureSchema(sql);

    const logger = createLogger({ service: "agents" });

    const accountClient = new AccountClient({
      baseUrl: accountBaseUrl,
      apiKey: accountApiKey,
      ...(accountInternalSecret ? { internalSecret: accountInternalSecret } : {}),
      logger,
    });

    const sandbox = createSandboxExecutor();

    // One shared at-most-once mutex (SPEC §6.3 / §6.4): the manual trigger
    // route and the cron scheduler coordinate on the same per-definition
    // locks, so a trigger cannot race a cron tick into a double run.
    const mutex = new MutexSet();

    const webRoot = join(dirname(fileURLToPath(import.meta.url)), "web");

    const app = createAgentsApp({
      db: sql,
      accountClient,
      sandbox,
      mutex,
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
    try {
      const { mountAgentsWeb } = await import("./web/mount.js");
      mountAgentsWeb(app, {
        baseUrl: appBaseUrl,
        serviceName: "Eloquent Agents",
        distributionDirs: {
          agent: join(webRoot, "agent"),
        },
        humanWebDir: join(webRoot, "human"),
      });
    } catch {
      // Web surfaces not available (build step not run), continue headless
      console.warn("agents: web surfaces not mounted (distributions not found)");
    }

    // Boot crash recovery (SPEC §6.3): unconditional — runs whether or not the
    // scheduler is enabled so that stale 'running' rows are always cleaned up
    // on restart, including in library-import / scheduler-disabled mode.
    crashRecovery({ db: sql, accountClient, sandbox, nodeEnv }).catch((err) => {
      console.error("Crash recovery failed:", err);
    });

    // Start scheduler if enabled (SPEC §1). Pass the shared mutex so the
    // cron loop and the manual trigger enforce one at-most-once lock set.
    if (schedulerEnabled) {
      const stopScheduler = startScheduler(
        {
          db: sql,
          accountClient,
          sandbox,
          nodeEnv,
        },
        mutex,
      );

      // Attach cleanup to process signals
      const cleanup = () => {
        stopScheduler();
        sql.end().catch(() => {});
      };
      process.on("SIGINT", cleanup);
      process.on("SIGTERM", cleanup);
    }

    return app;
  },
};

export default service;
