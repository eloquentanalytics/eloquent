import { serve } from "@hono/node-server";
import { createApp } from "./server.js";
import { createLogger, setLogger, TraceBuffer, registerAdminRoutes } from "./observability/index.js";
import { AccountClient, type KeyValidator } from "eloquentsurfaces/auth";
import { registerKeyRoutes } from "./auth/routes.js";
import { poolToSql } from "./auth/pg-sql-adapter.js";
import type { HandlerDeps } from "./handler.js";
import { ensureSchema } from "./schema.js";
import { sweepStale } from "./jobs.js";
import {
  registerWorkerRoutes,
  registerClientJobRoutes,
  registerAdminInspectorRoute,
} from "./jobs-routes.js";
import { mountWeb } from "./web/mount.js";
import { mountCompleteSurfaces, COMPLETE_VERSION } from "./surfaces-mount.js";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const port = parseInt(process.env.PORT ?? "3000", 10);
const eloquentApiKey = process.env.ELOQUENT_API_KEY ?? "";
const databaseUrl = process.env.DATABASE_URL ?? "";
const accountBaseUrl = process.env.ACCOUNT_BASE_URL ?? "";
const accountApiKey = process.env.ACCOUNT_API_KEY ?? "";
const accountInternalSecret = process.env.ACCOUNT_INTERNAL_SECRET || undefined;
/** auth.md §3.1 — complete's cache TTL default is 60s. */
const DEFAULT_KEY_CACHE_TTL_MS = 60_000;
const keyCacheTtlMs = parseInt(
  process.env.KEY_CACHE_TTL_MS ?? String(DEFAULT_KEY_CACHE_TTL_MS),
  10,
);
const waitBudgetMs = parseInt(process.env.WAIT_BUDGET_MS ?? "60000", 10);
const pollIntervalMs = parseInt(process.env.POLL_INTERVAL_MS ?? "2000", 10);
const jobDeadlineMs = parseInt(process.env.JOB_DEADLINE_MS ?? "300000", 10);
const claimWindowMs = parseInt(process.env.CLAIM_WINDOW_MS ?? "30000", 10);
const sweepIntervalMs = parseInt(process.env.SWEEP_INTERVAL_MS ?? "5000", 10);
const masterCallerSpecialistId =
  process.env.MASTER_CALLER_SPECIALIST_ID || null;

function isLocalPostgres(url: string): boolean {
  return /@(localhost|127\.0\.0\.1)[:/]/.test(url);
}

const logger = createLogger({
  level: process.env.LOG_LEVEL ?? "info",
  axiomDataset: process.env.AXIOM_DATASET,
  axiomToken: process.env.AXIOM_TOKEN,
  nodeEnv: process.env.NODE_ENV,
});
// Wire singleton so modules without dependency-injected loggers
// (e.g. AccountClient) can call `getLogger()` and reach the same sink.
setLogger(logger);

process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "uncaught_exception");
  logger.flush(() => process.exit(1));
});
process.on("unhandledRejection", (reason) => {
  logger.fatal({ reason }, "unhandled_rejection");
});

const traceBufferSize = parseInt(process.env.TRACE_BUFFER_SIZE ?? "50", 10);
const traceBuffer = new TraceBuffer(traceBufferSize);

if (!databaseUrl) {
  logger.error("DATABASE_URL is required");
  process.exit(1);
}

const { default: pg } = await import("pg");
// audit_events still carries a nullable bigint claim_epoch column for
// pre-task-42 rows. Override the int8 parser so the JS-side mirror is
// a number, not a string, on the (rare) read path.
pg.types.setTypeParser(20, (val: string) => parseInt(val, 10));
const pgPool = new pg.Pool({
  connectionString: databaseUrl,
  ssl: isLocalPostgres(databaseUrl) ? false : { rejectUnauthorized: false },
});

await ensureSchema(pgPool);
logger.info("complete schema ensured");

const handlerDeps: HandlerDeps = {
  pool: pgPool,
  waitBudgetMs,
  pollIntervalMs,
  jobDeadlineMs,
  ...(eloquentApiKey ? { eloquentApiKey } : {}),
  logger,
};

if (!accountBaseUrl || !accountApiKey) {
  logger.error(
    "ACCOUNT_BASE_URL and ACCOUNT_API_KEY are required (writes are delegated over HTTP per SPEC §1.2)",
  );
  process.exit(1);
}

// Shared eloquentsurfaces/auth AccountClient (auth.md §6) — the only
// write path. The optional ACCOUNT_INTERNAL_SECRET enables the HMAC layer
// for account's internal-gated endpoints (e.g. POST /api/keys/touch);
// without it touchLastUsed degrades to a logged no-op (auth.md §6.3).
const accountClient = new AccountClient({
  baseUrl: accountBaseUrl,
  apiKey: accountApiKey,
  ...(accountInternalSecret ? { internalSecret: accountInternalSecret } : {}),
  touchDebounceMs: keyCacheTtlMs,
  logger: logger as unknown as ConstructorParameters<typeof AccountClient>[0]["logger"],
});
logger.info(
  { accountBaseUrl, internalSecret: accountInternalSecret ? "set" : "unset" },
  "auth wired (reads: cross-schema SELECT via poolToSql; writes: shared AccountClient)",
);

const app = createApp(handlerDeps, {
  logger,
  db: poolToSql(pgPool),
  accountClient,
  masterCallerSpecialistId,
  keyCacheTtlMs,
});

// The same validator instance the /v1/* middleware uses — shared with the
// admin key routes so a revoke clears the in-memory cache (auth.md §3.2).
const validator = (app as unknown as { eqValidator?: KeyValidator }).eqValidator;

registerWorkerRoutes(app, { pool: pgPool, claimWindowMs });
registerClientJobRoutes(app, { pool: pgPool, jobDeadlineMs });

registerAdminRoutes(app, { traceBuffer });

registerKeyRoutes(app, {
  masterKey: eloquentApiKey || undefined,
  accountClient,
  ...(validator ? { validator } : {}),
});

// §5.11.1 operator job inspector — master-key only.
registerAdminInspectorRoute(app, { pool: pgPool });

// Mount the agent-facing discovery surfaces (llms.txt, robots.txt,
// /.well-known/{agent,mcp,oauth-protected-resource}, /api/surfaces,
// /api/openapi). See SPEC §9 and src/surfaces-mount.ts. Mounted before
// the web shells so the library's GET / handler (which we suppress via
// the enable allowlist) does not race with the agent shell's GET /.
{
  // BASE_URL is the canonical public origin (set by docker-compose to
  // https://complete.eloquentanalytics.com in prod). COMPLETE_BASE_URL
  // is the same value under the smoke-script env naming. Fall back to
  // localhost:<port> for dev where neither is set.
  const baseUrl =
    process.env.BASE_URL ??
    process.env.COMPLETE_BASE_URL ??
    `http://localhost:${port}`;
  mountCompleteSurfaces(app, { baseUrl });
  logger.info({ baseUrl, version: COMPLETE_VERSION }, "complete surfaces mounted");
}

// Mount the agent shell at / and the human operator dashboard at /app/*.
// Both directories are baked into the docker image alongside the compiled
// JS; see lib/complete/spec/web-agent.md and web-human.md.
{
  const here = dirname(fileURLToPath(import.meta.url));
  const agentDir = resolve(here, "web", "agent");
  const humanDir = resolve(here, "web", "human");
  mountWeb(app, { agentDir, humanDir });
  logger.info({ agentDir, humanDir }, "complete web shells mounted");
}

const sweeper = setInterval(() => {
  sweepStale(pgPool)
    .then(({ reposted, expired }) => {
      if (reposted > 0 || expired > 0) {
        logger.info({ reposted, expired }, "sweep");
      }
    })
    .catch((err) => logger.error({ err }, "sweep failed"));
}, sweepIntervalMs);

const server = serve({ fetch: app.fetch, port }, (info) => {
  logger.info({ port: info.port }, `complete listening on http://localhost:${info.port}`);
});

async function shutdown() {
  logger.info("Shutting down...");
  clearInterval(sweeper);
  if (pgPool) {
    await pgPool.end();
    logger.info("Postgres pool closed");
  }
  server.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
