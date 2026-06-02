import { describe, it, expect, beforeEach } from "vitest";
import { RedisQueueClient } from "../../../src/queue/client.js";
import type { RedisLike } from "../../../src/queue/types.js";
import type { ChatCompletionRequest, ChatCompletionResponse } from "../../../src/types.js";

// --- In-memory Redis mock ---

class MockRedis implements RedisLike {
  private hashes = new Map<string, Record<string, string>>();
  private sortedSets = new Map<string, Map<string, number>>();
  private sets = new Map<string, Set<string>>();
  private ttls = new Map<string, number>();

  async hset(key: string, data: Record<string, string>): Promise<number> {
    const existing = this.hashes.get(key) ?? {};
    Object.assign(existing, data);
    this.hashes.set(key, existing);
    return Object.keys(data).length;
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return this.hashes.get(key) ?? {};
  }

  async zadd(key: string, score: number, member: string): Promise<number> {
    if (!this.sortedSets.has(key)) this.sortedSets.set(key, new Map());
    this.sortedSets.get(key)!.set(member, score);
    return 1;
  }

  async zrangebyscore(
    key: string,
    min: number | string,
    max: number | string,
    ...args: string[]
  ): Promise<string[]> {
    const set = this.sortedSets.get(key);
    if (!set) return [];
    const minVal = min === "-inf" ? -Infinity : Number(min);
    const maxVal = max === "+inf" ? Infinity : Number(max);
    const entries = [...set.entries()]
      .filter(([, score]) => score >= minVal && score <= maxVal)
      .sort((a, b) => a[1] - b[1])
      .map(([member]) => member);
    // Handle LIMIT offset count
    const limitIdx = args.indexOf("LIMIT");
    if (limitIdx !== -1) {
      const offset = parseInt(args[limitIdx + 1], 10);
      const count = parseInt(args[limitIdx + 2], 10);
      return entries.slice(offset, offset + count);
    }
    return entries;
  }

  async zrem(key: string, ...members: string[]): Promise<number> {
    const set = this.sortedSets.get(key);
    if (!set) return 0;
    let removed = 0;
    for (const m of members) {
      if (set.delete(m)) removed++;
    }
    return removed;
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

  async srem(key: string, ...members: string[]): Promise<number> {
    const set = this.sets.get(key);
    if (!set) return 0;
    let removed = 0;
    for (const m of members) {
      if (set.delete(m)) removed++;
    }
    return removed;
  }

  async smembers(key: string): Promise<string[]> {
    return [...(this.sets.get(key) ?? [])];
  }

  async pexpire(key: string, ms: number): Promise<number> {
    this.ttls.set(key, ms);
    return 1;
  }

  async eval(
    script: string,
    numkeys: number,
    ...args: (string | number)[]
  ): Promise<unknown> {
    // Simulate the DEQUEUE_LUA script
    const pendingKey = args[0] as string;
    const processingKey = args[1] as string;
    const now = Number(args[2]);
    const jobPrefix = args[3] as string;

    const jobs = await this.zrangebyscore(
      pendingKey,
      "-inf",
      now,
      "LIMIT",
      "0",
      "1",
    );
    if (jobs.length === 0) return null;

    const id = jobs[0];
    await this.zrem(pendingKey, id);
    await this.sadd(processingKey, id);
    await this.hset(jobPrefix + id, {
      status: "processing",
      updatedAt: String(now),
    });

    return id;
  }

  getTtl(key: string): number | undefined {
    return this.ttls.get(key);
  }
}

// --- Test Fixtures ---

const simpleRequest: ChatCompletionRequest = {
  model: "gpt-4o",
  messages: [{ role: "user", content: "hello" }],
};

const stubResponse: ChatCompletionResponse = {
  id: "chatcmpl-123",
  object: "chat.completion",
  created: 1700000000,
  model: "gpt-4o",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "Hi!" },
      finish_reason: "stop",
    },
  ],
};

// --- Tests ---

describe("RedisQueueClient", () => {
  let redis: MockRedis;
  let client: RedisQueueClient;

  beforeEach(() => {
    redis = new MockRedis();
    client = new RedisQueueClient(redis);
  });

  describe("enqueue", () => {
    it("stores job hash and adds to sorted set", async () => {
      const job = await client.enqueue(simpleRequest);

      expect(job.id).toMatch(/^eq-/);
      expect(job.status).toBe("pending");
      expect(job.model).toBe("gpt-4o");
      expect(job.attempts).toBe(0);
      expect(job.maxAttempts).toBe(10);

      // Verify hash was stored
      const stored = await client.getJob(job.id);
      expect(stored).not.toBeNull();
      expect(stored!.request.model).toBe("gpt-4o");
    });

    it("returns job with correct shape", async () => {
      const job = await client.enqueue(simpleRequest);

      expect(job).toHaveProperty("id");
      expect(job).toHaveProperty("status");
      expect(job).toHaveProperty("model");
      expect(job).toHaveProperty("request");
      expect(job).toHaveProperty("result");
      expect(job).toHaveProperty("error");
      expect(job).toHaveProperty("attempts");
      expect(job).toHaveProperty("maxAttempts");
      expect(job).toHaveProperty("createdAt");
      expect(job).toHaveProperty("updatedAt");
      expect(job).toHaveProperty("nextAttemptAt");
      expect(job.result).toBeNull();
      expect(job.error).toBeNull();
    });
  });

  describe("getJob", () => {
    it("returns job for existing ID", async () => {
      const job = await client.enqueue(simpleRequest);
      const fetched = await client.getJob(job.id);
      expect(fetched).not.toBeNull();
      expect(fetched!.id).toBe(job.id);
      expect(fetched!.model).toBe("gpt-4o");
    });

    it("returns null for missing ID", async () => {
      const result = await client.getJob("eq-nonexistent");
      expect(result).toBeNull();
    });
  });

  describe("dequeue", () => {
    it("returns next ready job and sets status to processing", async () => {
      const job = await client.enqueue(simpleRequest);
      const dequeued = await client.dequeue();

      expect(dequeued).not.toBeNull();
      expect(dequeued!.id).toBe(job.id);
      expect(dequeued!.status).toBe("processing");
    });

    it("returns null when queue is empty", async () => {
      const dequeued = await client.dequeue();
      expect(dequeued).toBeNull();
    });
  });

  describe("completeJob", () => {
    it("stores result and sets TTL", async () => {
      const job = await client.enqueue(simpleRequest);
      await client.dequeue();
      await client.completeJob(job.id, stubResponse);

      const completed = await client.getJob(job.id);
      expect(completed!.status).toBe("completed");
      expect(completed!.result).toEqual(stubResponse);

      // Verify TTL was set
      const ttl = redis.getTtl(`eq:job:${job.id}`);
      expect(ttl).toBe(24 * 60 * 60 * 1000);
    });
  });

  describe("failJob", () => {
    it("stores error and sets TTL", async () => {
      const job = await client.enqueue(simpleRequest);
      await client.dequeue();
      const error = {
        error: {
          message: "Rate limited",
          type: "rate_limit_error",
          param: null,
          code: null,
        },
      };
      await client.failJob(job.id, error);

      const failed = await client.getJob(job.id);
      expect(failed!.status).toBe("failed");
      expect(failed!.error).toEqual(error);
    });
  });

  describe("requeueJob", () => {
    it("increments attempts and sets nextAttemptAt", async () => {
      const job = await client.enqueue(simpleRequest);
      await client.dequeue();

      const nextAttempt = Date.now() + 5000;
      await client.requeueJob(job.id, nextAttempt);

      const requeued = await client.getJob(job.id);
      expect(requeued!.status).toBe("pending");
      expect(requeued!.attempts).toBe(1);
      expect(requeued!.nextAttemptAt).toBe(nextAttempt);
    });
  });

  describe("recoverStale", () => {
    it("moves stale processing jobs back to pending", async () => {
      const job = await client.enqueue(simpleRequest);
      await client.dequeue();

      // Backdate updatedAt to make it stale
      await redis.hset(`eq:job:${job.id}`, {
        updatedAt: String(Date.now() - 10 * 60 * 1000), // 10 min ago
      });

      const recovered = await client.recoverStale();
      expect(recovered).toContain(job.id);

      const recoveredJob = await client.getJob(job.id);
      expect(recoveredJob!.status).toBe("pending");
    });

    it("does not recover recently updated jobs", async () => {
      const job = await client.enqueue(simpleRequest);
      await client.dequeue();

      const recovered = await client.recoverStale();
      expect(recovered).not.toContain(job.id);
    });
  });
});
