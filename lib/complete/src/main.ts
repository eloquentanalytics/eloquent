import { serve } from "@hono/node-server";
import { createApp } from "./server.js";
import { ModelRegistry } from "./registry.js";
import { defaultProfiles } from "./models.js";
import { BraveBackend } from "./search/brave.js";
import { LiteLLMClient, buildProfiles } from "./litellm/index.js";
import { registerModelsRoute } from "./models/routes.js";
import { createLogger, TraceBuffer, registerAdminRoutes } from "./observability/index.js";
import {
  RedisKeyStore,
  PostgresKeyStore,
  CachingKeyStore,
  DEFAULT_KEY_CACHE_TTL_MS,
  registerKeyRoutes,
} from "./auth/index.js";
import type { KeyStore } from "./auth/index.js";
import type { HandlerDeps } from "./handler.js";

const port = parseInt(process.env.PORT ?? "3000", 10);
const litellmBaseUrl = process.env.LITELLM_BASE_URL ?? "http://localhost:4000";
const litellmApiKey = process.env.LITELLM_MASTER_KEY ?? "";
const braveApiKey = process.env.BRAVE_API_KEY ?? "";
const eloquentApiKey = process.env.ELOQUENT_API_KEY ?? "";
const redisUrl = process.env.REDIS_URL ?? "";
const databaseUrl = process.env.DATABASE_URL ?? "";
const keyCacheTtlMs = parseInt(
  process.env.KEY_CACHE_TTL_MS ?? String(DEFAULT_KEY_CACHE_TTL_MS),
  10,
);

function isLocalPostgres(url: string): boolean {
  return /@(localhost|127\.0\.0\.1)[:/]/.test(url);
}
const schemaSettingName = process.env.LITELLM_MODEL_INFO_SCHEMA_SETTING_NAME ?? "model_info_schema";

// --- Logging ---
const logger = createLogger({
  level: process.env.LOG_LEVEL ?? "info",
  axiomDataset: process.env.AXIOM_DATASET,
  axiomToken: process.env.AXIOM_TOKEN,
  nodeEnv: process.env.NODE_ENV,
});

// --- Trace Buffer ---
const traceBufferSize = parseInt(process.env.TRACE_BUFFER_SIZE ?? "50", 10);
const traceBuffer = new TraceBuffer(traceBufferSize);
const traceDir = process.env.TRACE_DIR ?? "./traces";

// --- Dynamic Model Profile Loading ---
const litellmClient = new LiteLLMClient({ baseUrl: litellmBaseUrl, apiKey: litellmApiKey });
let profiles;
try {
  const entries = await litellmClient.fetchDetailedModels({ managedOnly: true });
  profiles = buildProfiles(entries);
  logger.info({ profileCount: profiles.length }, "Loaded model profiles from LiteLLM");
} catch (err) {
  logger.warn({ err }, "Failed to fetch model info, falling back to defaults");
  profiles = defaultProfiles;
}

const registry = new ModelRegistry(profiles);

const searchBackend = braveApiKey
  ? new BraveBackend({ apiKey: braveApiKey })
  : { search: async () => [] as never[] };

const handlerDeps: HandlerDeps = {
  registry,
  searchBackend,
  litellmBaseUrl,
  litellmApiKey,
  ...(eloquentApiKey ? { eloquentApiKey } : {}),
  logger,
  traceBuffer,
  traceDir,
};

let keyStore: KeyStore | undefined;
let redis: import("ioredis").default | undefined;
let pgPool: import("pg").Pool | undefined;

if (redisUrl) {
  const { default: Redis } = await import("ioredis");
  redis = new Redis(redisUrl);
}

// Key store: prefer Postgres (shared litellm-db, `eloquentcomplete` schema)
// when DATABASE_URL is set; otherwise fall back to Redis. Either way the hot
// auth path reads through a short in-memory TTL cache.
if (databaseUrl) {
  const { default: pg } = await import("pg");
  pgPool = new pg.Pool({
    connectionString: databaseUrl,
    ssl: isLocalPostgres(databaseUrl) ? false : { rejectUnauthorized: false },
  });
  const pgStore = new PostgresKeyStore(pgPool);
  await pgStore.init();
  keyStore = new CachingKeyStore(pgStore, keyCacheTtlMs);
  logger.info("API key store enabled (Postgres, eloquentcomplete schema)");
} else if (redis) {
  keyStore = new CachingKeyStore(
    new RedisKeyStore(redis as any),
    keyCacheTtlMs,
  );
  logger.info("API key store enabled (Redis)");
}

const app = createApp(handlerDeps, { logger, keyStore });

// --- Models endpoint (queries LiteLLM for managed models) ---
registerModelsRoute(app, { litellmClient, schemaSettingName });

// --- Admin endpoints (failure traces) ---
registerAdminRoutes(app, { traceBuffer });

// --- Admin endpoints (API key management) ---
registerKeyRoutes(app, {
  masterKey: eloquentApiKey || undefined,
  keyStore,
});

// --- Optional Queue Service (gated on REDIS_URL) ---

let queueWorker: import("./queue/worker.js").QueueWorker | null = null;

if (redisUrl && redis) {
  const { RedisQueueClient, QueueWorker, registerQueueRoutes } = await import(
    "./queue/index.js"
  );

  const client = new RedisQueueClient(redis as any);

  registerQueueRoutes(app, { client, registry });

  queueWorker = new QueueWorker({ client, handlerDeps, logger });
  await queueWorker.start();

  logger.info("Queue service enabled (Redis connected)");
}

const server = serve({ fetch: app.fetch, port }, (info) => {
  logger.info({ port: info.port }, `eloquentcomplete listening on http://localhost:${info.port}`);
});

// --- Graceful Shutdown ---

async function shutdown() {
  logger.info("Shutting down...");
  if (queueWorker) {
    await queueWorker.stop();
    logger.info("Queue worker stopped");
  }
  if (pgPool) {
    await pgPool.end();
    logger.info("Postgres pool closed");
  }
  server.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
