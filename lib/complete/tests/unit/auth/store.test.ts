import { describe, it, expect, beforeEach } from "vitest";
import { RedisKeyStore } from "../../../src/auth/store.js";
import type { KeyRedisLike } from "../../../src/auth/store.js";
import { hashKey } from "../../../src/auth/keys.js";

class MockRedis implements KeyRedisLike {
  private hashes = new Map<string, Record<string, string>>();
  private sets = new Map<string, Set<string>>();

  async hset(key: string, data: Record<string, string>): Promise<number> {
    const existing = this.hashes.get(key) ?? {};
    Object.assign(existing, data);
    this.hashes.set(key, existing);
    return Object.keys(data).length;
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return this.hashes.get(key) ?? {};
  }

  async sadd(key: string, ...members: string[]): Promise<number> {
    if (!this.sets.has(key)) this.sets.set(key, new Set());
    let added = 0;
    for (const m of members) {
      if (!this.sets.get(key)!.has(m)) {
        this.sets.get(key)!.add(m);
        added++;
      }
    }
    return added;
  }

  async smembers(key: string): Promise<string[]> {
    return [...(this.sets.get(key) ?? [])];
  }
}

describe("RedisKeyStore", () => {
  let redis: MockRedis;
  let store: RedisKeyStore;

  beforeEach(() => {
    redis = new MockRedis();
    store = new RedisKeyStore(redis);
  });

  it("createKey stores hash only, not plaintext", async () => {
    const { key, metadata } = await store.createKey({ label: "test" });
    expect(key).toMatch(/^eqk-/);
    expect(metadata.label).toBe("test");
    expect(metadata.revoked).toBe(false);

    const hash = hashKey(key);
    const stored = await store.getByHash(hash);
    expect(stored?.id).toBe(metadata.id);

    const allHashes = await redis.smembers("eqk:keys");
    expect(allHashes).toContain(hash);
    const record = await redis.hgetall(`eqk:key:${hash}`);
    expect(record).not.toHaveProperty("key");
    expect(JSON.stringify(record)).not.toContain(key);
  });

  it("listKeys returns metadata without secrets", async () => {
    const { key } = await store.createKey({ label: "a" });
    const keys = await store.listKeys();
    expect(keys).toHaveLength(1);
    expect(keys[0].label).toBe("a");
    expect(keys[0]).not.toHaveProperty("key");
    expect(keys[0]).not.toHaveProperty("hash");
    expect(JSON.stringify(keys)).not.toContain(key);
  });

  it("revokeById is idempotent", async () => {
    const { metadata } = await store.createKey();
    const first = await store.revokeById(metadata.id);
    expect(first?.revoked).toBe(true);

    const second = await store.revokeById(metadata.id);
    expect(second?.revoked).toBe(true);
  });

  it("revokeById returns null for unknown id", async () => {
    expect(await store.revokeById("missing")).toBeNull();
  });

  it("touchLastUsed updates lastUsedAt", async () => {
    const { key } = await store.createKey();
    const hash = hashKey(key);
    await store.touchLastUsed(hash);
    const meta = await store.getByHash(hash);
    expect(meta?.lastUsedAt).toBeTypeOf("number");
  });
});
