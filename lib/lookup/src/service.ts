import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Hono } from "hono";
import postgres from "postgres";
import { createLookupApp } from "./app.js";
import { ensureSchema } from "./schema.js";
import { log } from "./lib/logger.js";
import { createPostgresKeyStore } from "./lib/store-postgres.js";
import { createAssessor } from "./lib/assess.js";
import { createCompleteClient } from "./lib/complete-client.js";
import { startScheduler } from "./lib/scheduler.js";

export interface ServiceModule {
  name: "lookup";
  createApp(env: NodeJS.ProcessEnv): Promise<Hono>;
}

const service: ServiceModule = {
  name: "lookup" as const,

  async createApp(env: NodeJS.ProcessEnv): Promise<Hono> {
    const databaseUrl = env.DATABASE_URL;
    if (!databaseUrl) throw new Error("Missing DATABASE_URL");

    const eloquentApiKey = env.ELOQUENT_API_KEY;
    if (!eloquentApiKey) throw new Error("Missing ELOQUENT_API_KEY");

    const sql = postgres(databaseUrl);

    await ensureSchema(sql);
    log.info("lookup_schema_ready");

    const store = createPostgresKeyStore(sql);
    const defaultModel = env.LOOKUP_DEFAULT_MODEL || "claude-sonnet-4";

    const assessor =
      env.COMPLETE_BASE_URL && env.COMPLETE_API_KEY && env.COMPLETE_SPECIALIST_ID
        ? createAssessor({
            store,
            complete: createCompleteClient({
              baseUrl: env.COMPLETE_BASE_URL,
              apiKey: env.COMPLETE_API_KEY,
              specialistId: env.COMPLETE_SPECIALIST_ID,
            }),
            log,
          })
        : undefined;

    const app = createLookupApp({
      db: sql,
      eloquentApiKey,
      accountBaseUrl: env.ACCOUNT_BASE_URL || undefined,
      accountApiKey: env.ACCOUNT_API_KEY || undefined,
      store,
      assessor,
      defaultModel,
    });

    // Mount agent console + human dashboard via surfaces. Falls back
    // gracefully on a fresh build that lacks dist/web/* — surfaces'
    // builtins render even without a per-service distribution.
    const appBaseUrl = env.APP_BASE_URL ?? `http://localhost:${env.PORT ?? "3000"}`;
    const webRoot = join(dirname(fileURLToPath(import.meta.url)), "web");
    try {
      const { mountLookupWeb } = await import("./web/mount.js");
      mountLookupWeb(app, {
        baseUrl: appBaseUrl,
        serviceName: "Eloquent Lookup",
        distributionDirs: { agent: join(webRoot, "agent") },
        humanWebDir: join(webRoot, "human"),
      });
      log.info("lookup_web_mounted");
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "lookup_web_mount_skipped",
      );
    }

    // Background refresh scheduler. Disabled when no assessor is
    // configured (without complete it has nothing to do anyway).
    const schedulerEnabled = (env.LOOKUP_SCHEDULER_ENABLED ?? "true") !== "false";
    const intervalMs = Number.parseInt(env.LOOKUP_SCHEDULER_INTERVAL_MS ?? "60000", 10);
    const batchSize = Number.parseInt(env.LOOKUP_SCHEDULER_BATCH_SIZE ?? "10", 10);
    const scheduler =
      schedulerEnabled && assessor
        ? startScheduler({ store, assessor, intervalMs, batchSize, defaultModel, log })
        : null;

    const cleanup = () => {
      if (scheduler) scheduler.stop().catch(() => {});
      sql.end().catch((err) => log.error({ err }, "lookup_sql_end_failed"));
    };
    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);

    return app;
  },
};

export default service;
