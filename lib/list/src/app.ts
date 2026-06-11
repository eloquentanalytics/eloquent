import { Hono } from "hono";
import type postgres from "postgres";
import { edgeErrorHandler } from "eloquentsurfaces";
import { installHonoLogging } from "eloquentsurfaces/hono";
import {
  createKeyValidator,
  createAuthMiddleware,
  type AccountClient,
  type Sql,
} from "eloquentsurfaces/auth";
import { createHealthRoutes } from "./routes/health.js";
import { createListRoutes } from "./routes/list.js";
import { createAdminRoutes } from "./routes/admin.js";
import { createPostgresListStore } from "./lib/store-postgres.js";
import { createCompleteClient } from "./lib/complete-client.js";
import { createPollsClient } from "./lib/polls-client.js";
import { createDiscoverer } from "./lib/discover.js";
import { createDeduper } from "./lib/dedup.js";
import { createJudger } from "./lib/judge.js";
import { createRemovalSweeper } from "./lib/remove.js";
import { createRunner } from "./lib/run.js";
import { log } from "./lib/logger.js";
import type { ListStore } from "./lib/store.js";
import type { Runner } from "./lib/run.js";

export interface AppDeps {
  db: postgres.Sql;
  eloquentApiKey: string;
  /**
   * Optional AccountClient (eloquentsurfaces/auth §6). When present,
   * `touchLastUsed` is wired into the key validator so `last_used_at`
   * is updated on each successful auth. Omit (no ACCOUNT_BASE_URL /
   * ACCOUNT_API_KEY) and touches are skipped — auth is unaffected.
   */
  accountClient?: AccountClient;
  /**
   * Optional store override — tests swap in an in-memory implementation.
   * Production callers leave this undefined and the postgres store is
   * constructed from `db`.
   */
  store?: ListStore;
  /**
   * Optional pre-built runner — tests pass a fake directly. In production
   * the runner is composed from `completeBaseUrl` + `completeApiKey` +
   * `judgeModels`. Omit and `POST /api/list/:slug/refresh` returns 503
   * while every other route still functions.
   */
  runner?: Runner;
  completeBaseUrl?: string;
  completeApiKey?: string;
  completeSpecialistId?: string;
  /** LIST_DISCOVERY_MODEL. */
  discoveryModel?: string;
  /** LIST_DEDUP_MODEL. */
  dedupModel?: string;
  /** Model panel for the polls fan-out. Default: claude-sonnet-4,gpt-4o,gemini-2-flash. */
  judgeModels?: string[];
  /** LIST_JUDGE_PANEL_SIZE. */
  panelSize?: number;
  /** LIST_JUDGE_ACCEPT_THRESHOLD. */
  acceptThreshold?: number;
  /** LIST_DEDUP_CONFIDENCE_THRESHOLD. */
  dedupConfidenceThreshold?: number;
  /** LIST_DEDUP_MAX_PAIRS. */
  dedupMaxPairs?: number;
  /** LIST_JUDGE_MAX_CANDIDATES. */
  judgeMaxCandidates?: number;
  /** LIST_REMOVAL_BATCH_SIZE. */
  removalBatchSize?: number;
  /** LIST_PROMPT_POSITIVE_K. */
  positiveLimit?: number;
  /** LIST_PROMPT_NEGATIVE_K. */
  negativeLimit?: number;
  /** LIST_PROMPT_EXAMPLES_CHAR_BUDGET. */
  charBudget?: number;
  /** LIST_MAX_RUN_COST_USD. */
  maxRunCostUsd?: number;
}

/**
 * Compose the list Hono app. Mirrors lookup's app.ts:
 *   - install pino/hono logging (request id + http_request lines)
 *   - install surfaces' RFC 9457 problem+json error handler
 *   - mount /health with no auth
 *   - gate /api/* on bearer auth
 *   - mount list + admin route groups
 *
 * When complete is not configured, the store is still wired (read
 * routes work) but `POST /api/list/:slug/refresh` returns 503. This is
 * the same optional-pipeline shape lookup uses for its `assessor`.
 */
export function createListApp(deps: AppDeps): Hono {
  const { db, eloquentApiKey, accountClient } = deps;
  const store = deps.store ?? createPostgresListStore(db);

  const positiveLimit = deps.positiveLimit ?? 8;
  const negativeLimit = deps.negativeLimit ?? 4;
  const charBudget = deps.charBudget ?? 2000;
  const panelSize = deps.panelSize ?? 3;
  const acceptThreshold = deps.acceptThreshold ?? 0.7;
  const dedupConfidenceThreshold = deps.dedupConfidenceThreshold ?? 0.7;
  const dedupMaxPairs = deps.dedupMaxPairs ?? 20;
  const judgeMaxCandidates = deps.judgeMaxCandidates ?? 20;
  const removalBatchSize = deps.removalBatchSize ?? 25;
  const maxRunCostUsd = deps.maxRunCostUsd ?? 5;
  const discoveryModel = deps.discoveryModel ?? "claude-sonnet-4";
  const dedupModel = deps.dedupModel ?? "claude-sonnet-4";
  const judgeModels = deps.judgeModels ?? [
    "claude-sonnet-4",
    "gpt-4o",
    "gemini-2-flash",
  ];

  let runner: Runner | undefined = deps.runner;
  if (
    !runner &&
    deps.completeBaseUrl &&
    deps.completeApiKey &&
    deps.completeSpecialistId
  ) {
    const complete = createCompleteClient({
      baseUrl: deps.completeBaseUrl,
      apiKey: deps.completeApiKey,
      specialistId: deps.completeSpecialistId,
    });
    const polls = createPollsClient({
      complete,
      models: judgeModels,
      logger: {
        warn: (msg, meta) => log.warn({ meta }, msg),
      },
    });
    const discoverer = createDiscoverer({
      store,
      complete,
      model: discoveryModel,
      positiveLimit,
      negativeLimit,
      charBudget,
      log,
    });
    const deduper = createDeduper({
      store,
      complete,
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
  }

  const app = new Hono();

  // Surfaces plumbing: pino → stdout → journald, plus per-request
  // http_request log lines and X-Request-Id propagation. Mount before
  // any routes so every request is observed.
  installHonoLogging(app, log);

  // Last-resort error handler — surfaces' RFC 9457 problem+json
  // shape keeps 500 bodies consistent across services.
  app.onError((err, c) => {
    const requestId = (c as unknown as { get(k: string): unknown }).get("requestId");
    log.error({ err, request_id: requestId, path: c.req.path }, "unhandled_error");
    return edgeErrorHandler(err);
  });

  app.route("/", createHealthRoutes(db));

  // Shared key validator (SPEC §8.1) — one instance shared by the API
  // middleware. last_used_at is delegated via touchLastUsed when the
  // AccountClient is configured (ACCOUNT_BASE_URL + ACCOUNT_API_KEY present).
  const validator = createKeyValidator({
    db: db as unknown as Sql,
    schema: "account",
    masterKey: eloquentApiKey || undefined,
    ...(accountClient ? { onValidKey: (keyHash) => accountClient.touchLastUsed(keyHash) } : {}),
  });

  app.use("/api/*", createAuthMiddleware(validator));

  app.route("/", createListRoutes({ store, runner }));
  app.route("/", createAdminRoutes({ store }));

  return app;
}
