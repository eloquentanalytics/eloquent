export { generateKey, hashKey, hasKeyPrefix, isValidKey } from "./keys.js";
export type { IsValidKeyOptions } from "./keys.js";
export type { KeyMetadata } from "./store.js";

export { RedisKeyStore } from "./store.js";
export type { KeyStore, KeyRedisLike } from "./store.js";

export { PostgresKeyStore, KEY_SCHEMA, KEY_TABLE } from "./pg-store.js";
export type { PgLike, PgQueryResult } from "./pg-store.js";

export { CachingKeyStore, DEFAULT_KEY_CACHE_TTL_MS } from "./cache.js";

export { resolveAuth, requireAuth, masterOnly } from "./middleware.js";
export type { ResolveAuthOptions } from "./middleware.js";

export { registerKeyRoutes } from "./routes.js";
export type { KeyRouteDeps } from "./routes.js";
