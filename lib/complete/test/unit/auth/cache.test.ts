import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { CachingKeyStore } from "../../../src/auth/cache.js";
import type { KeyStore, KeyMetadata } from "../../../src/auth/store.js";

function meta(over: Partial<KeyMetadata> = {}): KeyMetadata {
  return {
    id: "id-1",
    specialistId: null,
    label: "",
    createdAt: 1,
    lastUsedAt: null,
    revoked: false,
    ...over,
  };
}

class CountingStore implements KeyStore {
  getByHashCalls = 0;
  touchCalls = 0;
  current: KeyMetadata | null = meta();

  async createKey() {
    return { key: "eqk-created", metadata: meta() };
  }
  async getByHash() {
    this.getByHashCalls++;
    return this.current;
  }
  async listKeys() {
    return [];
  }
  async revokeById() {
    return meta({ revoked: true });
  }
  async touchLastUsed() {
    this.touchCalls++;
  }
}

const TTL = 60_000;

describe("CachingKeyStore", () => {
  let inner: CountingStore;
  let store: CachingKeyStore;

  beforeEach(() => {
    vi.useFakeTimers();
    inner = new CountingStore();
    store = new CachingKeyStore(inner, TTL);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("serves getByHash from cache within the TTL", async () => {
    await store.getByHash("h");
    await store.getByHash("h");
    await store.getByHash("h");
    expect(inner.getByHashCalls).toBe(1);
  });

  it("refetches after the TTL expires", async () => {
    await store.getByHash("h");
    vi.advanceTimersByTime(TTL + 1);
    await store.getByHash("h");
    expect(inner.getByHashCalls).toBe(2);
  });

  it("throttles touchLastUsed to once per TTL", async () => {
    await store.touchLastUsed("h");
    await store.touchLastUsed("h");
    expect(inner.touchCalls).toBe(1);

    vi.advanceTimersByTime(TTL + 1);
    await store.touchLastUsed("h");
    expect(inner.touchCalls).toBe(2);
  });

  it("evicts cache on revoke so a revoked key is not served stale", async () => {
    await store.getByHash("h");
    expect(inner.getByHashCalls).toBe(1);

    await store.revokeById("id-1");
    inner.current = meta({ revoked: true });

    const after = await store.getByHash("h");
    expect(inner.getByHashCalls).toBe(2);
    expect(after?.revoked).toBe(true);
  });
});
