import { Hono } from "hono";
import type postgres from "postgres";
import { edgeErrorHandler } from "eloquentsurfaces";
import { installHonoLogging } from "eloquentsurfaces/hono";
import {
  createKeyValidator,
  createAuthMiddleware,
  AccountClient,
  type Sql,
} from "./middleware/auth.js";
import { createHealthRoutes } from "./routes/health.js";
import { createLookupRoutes } from "./routes/lookup.js";
import { createAdminRoutes } from "./routes/admin.js";
import { createPostgresKeyStore } from "./lib/store-postgres.js";
import { createAssessor } from "./lib/assess.js";
import { createCompleteClient } from "./lib/complete-client.js";
import { log } from "./lib/logger.js";
import type { Assessor } from "./lib/assess.js";
import type { KeyStore } from "./lib/store.js";

export interface AppDeps {
  db: postgres.Sql;
  eloquentApiKey?: string;
  /**
   * Optional AccountClient injected by tests or constructed from
   * ACCOUNT_BASE_URL + ACCOUNT_API_KEY when both are set. Provides
   * touchLastUsed for last_used_at updates (SPEC §7.2).
   */
  accountClient?: { touchLastUsed(keyHash: string): void };
  /** Origin of the account service. Required for touch-last-used (SPEC §7.2). */
  accountBaseUrl?: string;
  /** Bearer token for the account service. Required for touch-last-used. */
  accountApiKey?: string;
  /**
   * Optional store override — used by tests to swap in an in-memory
   * implementation. Production callers leave this undefined and the
   * postgres store is constructed from `db`.
   */
  store?: KeyStore;
  /**
   * Optional assessor that drives the prompt → complete → parse → record
   * pipeline. Tests pass a fake directly. In production, the assessor
   * is constructed from `completeBaseUrl` + `completeApiKey` (omit both
   * to disable the LLM assessment path entirely; `/assess` and the
   * on-read trigger return 503/no-op).
   */
  assessor?: Assessor;
  completeBaseUrl?: string;
  completeApiKey?: string;
  completeSpecialistId?: string;
  defaultModel?: string;
}

export function createLookupApp(deps: AppDeps): Hono {
  const { db } = deps;
  const store = deps.store ?? createPostgresKeyStore(db);
  const assessor =
    deps.assessor ??
    (deps.completeBaseUrl && deps.completeApiKey && deps.completeSpecialistId
      ? createAssessor({
          store,
          complete: createCompleteClient({
            baseUrl: deps.completeBaseUrl,
            apiKey: deps.completeApiKey,
            specialistId: deps.completeSpecialistId,
          }),
          log,
        })
      : undefined);

  // Resolve AccountClient for touchLastUsed (SPEC §7.2). Use an injected
  // client (test seam) when present; otherwise construct one when both
  // ACCOUNT_BASE_URL and ACCOUNT_API_KEY are provided. Omit entirely when
  // neither is set — onValidKey is left undefined and last_used_at is not
  // updated (acceptable until compose follow-up wires the env vars).
  const touchClient: { touchLastUsed(keyHash: string): void } | undefined =
    deps.accountClient ??
    (deps.accountBaseUrl && deps.accountApiKey
      ? new AccountClient({
          baseUrl: deps.accountBaseUrl,
          apiKey: deps.accountApiKey,
        })
      : undefined);

  const validator = createKeyValidator({
    db: db as unknown as Sql,
    schema: "account",
    masterKey: deps.eloquentApiKey,
    onValidKey: touchClient
      ? (keyHash) => touchClient.touchLastUsed(keyHash)
      : undefined,
  });

  const app = new Hono();

  // Surfaces plumbing: pino → stdout → journald, plus per-request
  // http_request log lines and X-Request-Id propagation. Mount before
  // any routes so every request is observed.
  installHonoLogging(app, log);

  // Last-resort error handler — surfaces' RFC 9457 problem+json
  // shape keeps 500 bodies consistent across services. The structured
  // log line carries the request_id stamped by `installHonoLogging`
  // so the 500 can be correlated back to its http_request entry.
  app.onError((err, c) => {
    const requestId = (c as unknown as { get(k: string): unknown }).get("requestId");
    log.error({ err, request_id: requestId, path: c.req.path }, "unhandled_error");
    return edgeErrorHandler(err);
  });

  app.route("/", createHealthRoutes(db));

  app.use("/api/*", createAuthMiddleware(validator));

  app.route("/", createLookupRoutes({ store, assessor, defaultModel: deps.defaultModel }));
  app.route("/", createAdminRoutes({ store }));

  return app;
}
