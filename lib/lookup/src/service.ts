import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Hono } from "hono";
import postgres from "postgres";
import { createLookupApp } from "./app.js";
import { ensureSchema } from "./schema.js";
import { log } from "./lib/logger.js";
import { createPostgresKeyStore } from "./lib/store-postgres.js";
import { createAssessor } from "./lib/assess.js";
import { createJobsClient } from "./lib/jobs-client.js";
import { startScheduler } from "./lib/scheduler.js";

export interface ServiceModule {
  name: "lookup";
  createApp(env: NodeJS.ProcessEnv): Promise<Hono>;
}

/**
 * Resolve the jobs-service connection triple from env, accepting
 * JOBS_* (primary) or COMPLETE_* (deprecated fallback, SPEC §6).
 *
 * Returns null when neither complete triple is present — assessment
 * pipeline is disabled.
 *
 * Exported for unit testing.
 */
export function resolveJobsEnv(env: Record<string, string | undefined>): {
  baseUrl: string;
  apiKey: string;
  specialistId: string;
  /** true when the deprecated COMPLETE_* names were used */
  deprecated: boolean;
} | null {
  const jobsBaseUrl = env.JOBS_BASE_URL;
  const jobsApiKey = env.JOBS_API_KEY;
  const jobsSpecialistId = env.JOBS_SPECIALIST_ID;

  if (jobsBaseUrl && jobsApiKey && jobsSpecialistId) {
    return { baseUrl: jobsBaseUrl, apiKey: jobsApiKey, specialistId: jobsSpecialistId, deprecated: false };
  }

  // Deprecated fallback: accept COMPLETE_* during the compat window.
  const completeBaseUrl = env.COMPLETE_BASE_URL;
  const completeApiKey = env.COMPLETE_API_KEY;
  const completeSpecialistId = env.COMPLETE_SPECIALIST_ID;

  if (completeBaseUrl && completeApiKey && completeSpecialistId) {
    return { baseUrl: completeBaseUrl, apiKey: completeApiKey, specialistId: completeSpecialistId, deprecated: true };
  }

  return null;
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

    const jobsConn = resolveJobsEnv(env);
    if (jobsConn?.deprecated) {
      log.warn(
        { COMPLETE_BASE_URL: env.COMPLETE_BASE_URL },
        "lookup_jobs_env_deprecated: COMPLETE_BASE_URL/COMPLETE_API_KEY/COMPLETE_SPECIALIST_ID are deprecated — switch to JOBS_BASE_URL/JOBS_API_KEY/JOBS_SPECIALIST_ID",
      );
    }

    const assessor = jobsConn
      ? createAssessor({
          store,
          complete: createJobsClient({
            baseUrl: jobsConn.baseUrl,
            apiKey: jobsConn.apiKey,
            specialistId: jobsConn.specialistId,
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
    // configured (without jobs it has nothing to do anyway).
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
