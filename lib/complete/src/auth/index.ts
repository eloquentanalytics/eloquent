export { generateKey, hashKey, hasKeyPrefix, isValidKey } from "./keys.js";
export type { IsValidKeyOptions } from "./keys.js";
export type { KeyMetadata } from "./store.js";

export type { KeyStore } from "./store.js";

export { AccountKeyStore } from "./account-store.js";
export type { PgLike } from "./account-store.js";

export { CachingKeyStore, DEFAULT_KEY_CACHE_TTL_MS } from "./cache.js";

export { resolveAuth, requireAuth, masterOnly } from "./middleware.js";
export type { ResolveAuthOptions } from "./middleware.js";

export { registerKeyRoutes } from "./routes.js";
export type { KeyRouteDeps } from "./routes.js";
