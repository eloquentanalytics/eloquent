import { randomUUID } from "node:crypto";
import { generateKey, hashKey } from "./keys.js";

const KEY_HASH_PREFIX = "eqk:key:";
const KEYS_SET = "eqk:keys";
const ID_MAP = "eqk:idmap";

export interface KeyMetadata {
  id: string;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
  revoked: boolean;
}

export interface KeyStore {
  createKey(opts?: { label?: string }): Promise<{ key: string; metadata: KeyMetadata }>;
  getByHash(hash: string): Promise<KeyMetadata | null>;
  listKeys(): Promise<KeyMetadata[]>;
  revokeById(id: string): Promise<KeyMetadata | null>;
  touchLastUsed(hash: string): Promise<void>;
}

export interface KeyRedisLike {
  hset(key: string, data: Record<string, string>): Promise<number>;
  hgetall(key: string): Promise<Record<string, string>>;
  sadd(key: string, ...members: string[]): Promise<number>;
  smembers(key: string): Promise<string[]>;
}

export class RedisKeyStore implements KeyStore {
  constructor(private readonly redis: KeyRedisLike) {}

  async createKey(opts?: { label?: string }): Promise<{
    key: string;
    metadata: KeyMetadata;
  }> {
    const key = generateKey();
    const hash = hashKey(key);
    const id = randomUUID();
    const now = Date.now();
    const label = opts?.label ?? "";

    const metadata: KeyMetadata = {
      id,
      label,
      createdAt: now,
      lastUsedAt: null,
      revoked: false,
    };

    await this.redis.hset(KEY_HASH_PREFIX + hash, serializeMetadata(metadata));
    await this.redis.sadd(KEYS_SET, hash);
    await this.redis.hset(ID_MAP, { [id]: hash });

    return { key, metadata };
  }

  async getByHash(hash: string): Promise<KeyMetadata | null> {
    const data = await this.redis.hgetall(KEY_HASH_PREFIX + hash);
    if (!data || Object.keys(data).length === 0) return null;
    return deserializeMetadata(data);
  }

  async listKeys(): Promise<KeyMetadata[]> {
    const hashes = await this.redis.smembers(KEYS_SET);
    const keys: KeyMetadata[] = [];
    for (const hash of hashes) {
      const meta = await this.getByHash(hash);
      if (meta) keys.push(meta);
    }
    return keys.sort((a, b) => b.createdAt - a.createdAt);
  }

  async revokeById(id: string): Promise<KeyMetadata | null> {
    const idData = await this.redis.hgetall(ID_MAP);
    const hash = idData[id];
    if (!hash) return null;

    const existing = await this.getByHash(hash);
    if (!existing) return null;

    if (existing.revoked) {
      return existing;
    }

    const now = Date.now();
    await this.redis.hset(KEY_HASH_PREFIX + hash, {
      revoked: "true",
      updatedAt: String(now),
    });

    return { ...existing, revoked: true };
  }

  async touchLastUsed(hash: string): Promise<void> {
    const data = await this.redis.hgetall(KEY_HASH_PREFIX + hash);
    if (!data || Object.keys(data).length === 0) return;
    await this.redis.hset(KEY_HASH_PREFIX + hash, {
      lastUsedAt: String(Date.now()),
    });
  }
}

function serializeMetadata(meta: KeyMetadata): Record<string, string> {
  return {
    id: meta.id,
    label: meta.label,
    createdAt: String(meta.createdAt),
    lastUsedAt: meta.lastUsedAt !== null ? String(meta.lastUsedAt) : "",
    revoked: meta.revoked ? "true" : "false",
  };
}

function deserializeMetadata(data: Record<string, string>): KeyMetadata {
  return {
    id: data.id,
    label: data.label ?? "",
    createdAt: parseInt(data.createdAt, 10),
    lastUsedAt: data.lastUsedAt ? parseInt(data.lastUsedAt, 10) : null,
    revoked: data.revoked === "true",
  };
}
