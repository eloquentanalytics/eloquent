import { Hono } from "hono";
import type postgres from "postgres";
import { edgeErrorHandler } from "eloquentsurfaces";
import { installHonoLogging } from "eloquentsurfaces/hono";
import { createAuthMiddleware } from "./middleware/auth.js";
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
  eloquentApiKey: string;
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
  const { db, eloquentApiKey } = deps;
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

  const authMiddleware = createAuthMiddleware(db, eloquentApiKey);
  app.use("/api/*", authMiddleware);

  app.route("/", createLookupRoutes({ store, assessor, defaultModel: deps.defaultModel }));
  app.route("/", createAdminRoutes({ store }));

  return app;
}
