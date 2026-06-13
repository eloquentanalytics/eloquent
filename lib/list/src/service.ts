import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Hono } from "hono";
import postgres from "postgres";
import { AccountClient } from "eloquentsurfaces/auth";
import { createListApp } from "./app.js";
import { ensureSchema } from "./schema.js";
import { log } from "./lib/logger.js";
import { createPostgresListStore } from "./lib/store-postgres.js";
import { createJobsClient } from "./lib/jobs-client.js";
import { createPollsClient } from "./lib/polls-client.js";
import { createDiscoverer } from "./lib/discover.js";
import { createDeduper } from "./lib/dedup.js";
import { createJudger } from "./lib/judge.js";
import { createRemovalSweeper } from "./lib/remove.js";
import { createRunner } from "./lib/run.js";
import { startScheduler } from "./lib/scheduler.js";

export interface ServiceModule {
  name: "list";
  createApp(env: NodeJS.ProcessEnv): Promise<Hono>;
}

function intEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

function floatEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

const service: ServiceModule = {
  name: "list" as const,

  async createApp(env: NodeJS.ProcessEnv): Promise<Hono> {
    const databaseUrl = env.DATABASE_URL;
    if (!databaseUrl) throw new Error("Missing DATABASE_URL");
    const eloquentApiKey = env.ELOQUENT_API_KEY;
    if (!eloquentApiKey) throw new Error("Missing ELOQUENT_API_KEY");

    const sql = postgres(databaseUrl);

    await ensureSchema(sql);
    log.info("list_schema_ready");

    // Optional AccountClient for touchLastUsed (SPEC §8.1, auth.md §3.4).
    // Only constructed when both base URL and API key are present — list has
    // no ACCOUNT_BASE_URL / ACCOUNT_API_KEY in docker-compose today so this
    // is a no-op until the compose follow-up lands.
    const accountBaseUrl = env.ACCOUNT_BASE_URL;
    const accountApiKey = env.ACCOUNT_API_KEY;
    const accountInternalSecret = env.ACCOUNT_INTERNAL_SECRET;
    const accountClient =
      accountBaseUrl && accountApiKey
        ? new AccountClient({
            baseUrl: accountBaseUrl,
            apiKey: accountApiKey,
            ...(accountInternalSecret ? { internalSecret: accountInternalSecret } : {}),
          })
        : undefined;

    if (!accountClient) {
      log.warn({
        have_account_base_url: !!accountBaseUrl,
        have_account_api_key: !!accountApiKey,
      }, "list_account_client_disabled_last_used_at_not_tracked");
    }

    const store = createPostgresListStore(sql);

    // Pipeline knobs (SPEC §7). All are optional — defaults make the
    // service runnable out of the box once jobs/polls are configured.
    const discoveryModel = env.LIST_DISCOVERY_MODEL ?? "claude-sonnet-4";
    const dedupModel = env.LIST_DEDUP_MODEL ?? "claude-sonnet-4";
    const judgeModels = (env.LIST_JUDGE_MODELS ?? "claude-sonnet-4,gpt-4o,gemini-2-flash")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const panelSize = intEnv(env, "LIST_JUDGE_PANEL_SIZE", 3);
    const acceptThreshold = floatEnv(env, "LIST_JUDGE_ACCEPT_THRESHOLD", 0.7);
    const dedupConfidenceThreshold = floatEnv(env, "LIST_DEDUP_CONFIDENCE_THRESHOLD", 0.7);
    const dedupMaxPairs = intEnv(env, "LIST_DEDUP_MAX_PAIRS", 20);
    const judgeMaxCandidates = intEnv(env, "LIST_JUDGE_MAX_CANDIDATES", 20);
    const removalBatchSize = intEnv(env, "LIST_REMOVAL_BATCH_SIZE", 25);
    const positiveLimit = intEnv(env, "LIST_PROMPT_POSITIVE_K", 8);
    const negativeLimit = intEnv(env, "LIST_PROMPT_NEGATIVE_K", 4);
    const charBudget = intEnv(env, "LIST_PROMPT_EXAMPLES_CHAR_BUDGET", 2000);
    const maxRunCostUsd = floatEnv(env, "LIST_MAX_RUN_COST_USD", 5);

    // Resolve jobs env vars. JOBS_* are canonical; COMPLETE_* accepted as a
    // logged-deprecation fallback during the compat window (RENAME.md §2.4,
    // SPEC §7). When both are set, JOBS_* wins.
    const jobsBaseUrl = env.JOBS_BASE_URL ?? (env.COMPLETE_BASE_URL
      ? (log.warn({ deprecated_var: "COMPLETE_BASE_URL" }, "list_deprecated_env_var_use_JOBS_BASE_URL"), env.COMPLETE_BASE_URL)
      : undefined);
    const jobsApiKey = env.JOBS_API_KEY ?? (env.COMPLETE_API_KEY
      ? (log.warn({ deprecated_var: "COMPLETE_API_KEY" }, "list_deprecated_env_var_use_JOBS_API_KEY"), env.COMPLETE_API_KEY)
      : undefined);
    const jobsSpecialistId = env.JOBS_SPECIALIST_ID ?? (env.COMPLETE_SPECIALIST_ID
      ? (log.warn({ deprecated_var: "COMPLETE_SPECIALIST_ID" }, "list_deprecated_env_var_use_JOBS_SPECIALIST_ID"), env.COMPLETE_SPECIALIST_ID)
      : undefined);

    // Jobs + polls client construction. When jobs env is absent
    // the runner is never built; routes that need it return 503 (SPEC §7
    // wording: "when jobs env not configured: store still wired").
    let runner;
    if (jobsBaseUrl && jobsApiKey && jobsSpecialistId) {
      const jobs = createJobsClient({
        baseUrl: jobsBaseUrl,
        apiKey: jobsApiKey,
        specialistId: jobsSpecialistId,
      });
      const polls = createPollsClient({
        complete: jobs,
        models: judgeModels,
        logger: { warn: (msg, meta) => log.warn({ meta }, msg) },
      });
      const discoverer = createDiscoverer({
        store,
        complete: jobs,
        model: discoveryModel,
        positiveLimit,
        negativeLimit,
        charBudget,
        log,
      });
      const deduper = createDeduper({
        store,
        complete: jobs,
        model: dedupModel,
        confidenceThreshold: dedupConfidenceThreshold,
        maxPairsPerCandidate: 5,
        log,
      });
      const judger = createJudger({
        store,
        polls,
        panelSize,
        acceptThreshold,
        positiveLimit,
        negativeLimit,
        charBudget,
        log,
      });
      const remover = createRemovalSweeper({
        store,
        polls,
        panelSize,
        acceptThreshold,
        log,
      });
      runner = createRunner({
        store,
        discoverer,
        deduper,
        judger,
        remover,
        maxRunCostUsd,
        dedupMaxPairs,
        judgeMaxCandidates,
        removalBatchSize,
        log,
      });
    } else {
      log.warn(
        {
          have_jobs_base_url: !!jobsBaseUrl,
          have_jobs_api_key: !!jobsApiKey,
          have_jobs_specialist_id: !!jobsSpecialistId,
        },
        "list_pipeline_disabled_missing_jobs_env",
      );
    }

    const app = createListApp({
      db: sql,
      eloquentApiKey,
      accountClient,
      store,
      runner,
      jobsBaseUrl,
      jobsApiKey,
      jobsSpecialistId,
      discoveryModel,
      dedupModel,
      judgeModels,
      panelSize,
      acceptThreshold,
      dedupConfidenceThreshold,
      dedupMaxPairs,
      judgeMaxCandidates,
      removalBatchSize,
      positiveLimit,
      negativeLimit,
      charBudget,
      maxRunCostUsd,
    });

    // Mount agent console + human dashboard via surfaces. Soft-fail on a
    // fresh build that lacks dist/web/* — surfaces' builtins render even
    // without a per-service distribution.
    const appBaseUrl = env.APP_BASE_URL ?? `http://localhost:${env.PORT ?? "3000"}`;
    const webRoot = join(dirname(fileURLToPath(import.meta.url)), "web");
    try {
      // The web mount module is built separately (lib/list/src/web/*).
      // `import()` is wrapped in a dynamic specifier so tsc doesn't try
      // to statically resolve it during routes/service builds that
      // ship without web — surfaces' builtins still render in that case.
      const webModuleSpecifier = "./web/mount.js";
      const mod: { mountListWeb: (app: Hono, opts: unknown) => void } = await import(
        /* @vite-ignore */ webModuleSpecifier
      );
      mod.mountListWeb(app, {
        baseUrl: appBaseUrl,
        serviceName: "Eloquent List",
        distributionDirs: { agent: join(webRoot, "agent") },
        humanWebDir: join(webRoot, "human"),
      });
      log.info("list_web_mounted");
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "list_web_mount_skipped",
      );
    }

    // Background scheduler. Disabled when no runner is configured —
    // without jobs it has nothing to do anyway, and the scheduler
    // would just churn against an empty due-list.
    const schedulerEnabled = (env.LIST_SCHEDULER_ENABLED ?? "true") !== "false";
    const intervalMs = intEnv(env, "LIST_SCHEDULER_INTERVAL_MS", 60000);
    const batchSize = intEnv(env, "LIST_SCHEDULER_BATCH_SIZE", 5);
    const scheduler =
      schedulerEnabled && runner
        ? startScheduler({
            store,
            runner,
            intervalMs,
            batchSize,
            log: {
              info: (o, msg) => log.info(o, msg),
              warn: (o, msg) => log.warn(o, msg),
              error: (o, msg) => log.error(o, msg),
            },
          })
        : null;

    const cleanup = () => {
      if (scheduler) scheduler.stop().catch(() => {});
      sql.end().catch((err) => log.error({ err }, "list_sql_end_failed"));
    };
    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);

    return app;
  },
};

export default service;
