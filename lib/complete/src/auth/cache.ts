import { hashKey } from "./keys.js";
import type { KeyMetadata, KeyStore, KeyStoreCallCtx } from "./store.js";

export const DEFAULT_KEY_CACHE_TTL_MS = 60_000;

interface CacheEntry {
  value: KeyMetadata | null;
  expiresAt: number;
}

/**
 * Wraps a KeyStore with a short in-memory TTL cache so the hot auth path does
 * not hit the backing store on every request. Validity lookups (getByHash) are
 * cached for `ttlMs`; lastUsedAt writes are throttled to at most once per TTL
 * per key. Revocation/issuance evict locally; cross-instance staleness is
 * bounded by the TTL.
 */
export class CachingKeyStore implements KeyStore {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly lastTouch = new Map<string, number>();

  constructor(
    private readonly inner: KeyStore,
    private readonly ttlMs: number = DEFAULT_KEY_CACHE_TTL_MS,
  ) {}

  async createKey(opts?: { label?: string }, ctx?: KeyStoreCallCtx): Promise<{
    key: string;
    metadata: KeyMetadata;
  }> {
    const result = await this.inner.createKey(opts, ctx);
    this.cache.set(hashKey(result.key), {
      value: result.metadata,
      expiresAt: Date.now() + this.ttlMs,
    });
    return result;
  }

  async getByHash(hash: string): Promise<KeyMetadata | null> {
    const now = Date.now();
    const hit = this.cache.get(hash);
    if (hit && hit.expiresAt > now) {
      return hit.value;
    }
    const value = await this.inner.getByHash(hash);
    this.cache.set(hash, { value, expiresAt: now + this.ttlMs });
    return value;
  }

  async listKeys(ctx?: KeyStoreCallCtx): Promise<KeyMetadata[]> {
    return this.inner.listKeys(ctx);
  }

  async revokeById(id: string, ctx?: KeyStoreCallCtx): Promise<KeyMetadata | null> {
    const result = await this.inner.revokeById(id, ctx);
    // We don't track id -> hash here; revocation is rare, so drop everything
    // to guarantee the revoked key is not served stale from this instance.
    this.cache.clear();
    return result;
  }

  async touchLastUsed(hash: string): Promise<void> {
    const now = Date.now();
    const last = this.lastTouch.get(hash) ?? 0;
    if (now - last < this.ttlMs) return;
    this.lastTouch.set(hash, now);
    await this.inner.touchLastUsed(hash);
  }
}
