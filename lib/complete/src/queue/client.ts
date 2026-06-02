import type { ChatCompletionRequest, ChatCompletionResponse } from "../types.js";
import type { OpenAIErrorEnvelope } from "../upstream/errors.js";
import type { QueueJob, RedisLike, QueueConfig } from "./types.js";
import { defaultQueueConfig } from "./types.js";

const JOB_PREFIX = "eq:job:";
const PENDING_KEY = "eq:queue:pending";
const PROCESSING_KEY = "eq:set:processing";

/**
 * Lua script: atomically move a job from the pending sorted set to the processing set.
 * Returns the job ID if successful, null if no jobs available.
 */
const DEQUEUE_LUA = `
local pending = KEYS[1]
local processing = KEYS[2]
local now = tonumber(ARGV[1])
local job_prefix = ARGV[2]

local jobs = redis.call('ZRANGEBYSCORE', pending, '-inf', now, 'LIMIT', 0, 1)
if #jobs == 0 then return nil end

local id = jobs[1]
redis.call('ZREM', pending, id)
redis.call('SADD', processing, id)

local job_key = job_prefix .. id
redis.call('HSET', job_key, 'status', 'processing', 'updatedAt', tostring(now))

return id
`;

export class RedisQueueClient {
  private readonly redis: RedisLike;
  private readonly config: QueueConfig;

  constructor(redis: RedisLike, config: Partial<QueueConfig> = {}) {
    this.redis = redis;
    this.config = { ...defaultQueueConfig, ...config };
  }

  /** Generate a queue job ID */
  static generateId(): string {
    return `eq-${crypto.randomUUID()}`;
  }

  /** Enqueue a new chat completion request */
  async enqueue(
    request: ChatCompletionRequest,
    opts?: { correlationId?: string },
  ): Promise<QueueJob> {
    const id = RedisQueueClient.generateId();
    const now = Date.now();

    const job: QueueJob = {
      id,
      status: "pending",
      model: request.model,
      request,
      result: null,
      error: null,
      attempts: 0,
      maxAttempts: this.config.maxAttempts,
      createdAt: now,
      updatedAt: now,
      nextAttemptAt: now,
      correlationId: opts?.correlationId,
    };

    await this.redis.hset(JOB_PREFIX + id, serializeJob(job));
    await this.redis.zadd(PENDING_KEY, now, id);

    return job;
  }

  /** Get a job by ID. Returns null if not found. */
  async getJob(id: string): Promise<QueueJob | null> {
    const data = await this.redis.hgetall(JOB_PREFIX + id);
    if (!data || Object.keys(data).length === 0) return null;
    return deserializeJob(data);
  }

  /** Atomically dequeue the next ready job. Returns null if none available. */
  async dequeue(): Promise<QueueJob | null> {
    const now = Date.now();
    const id = (await this.redis.eval(
      DEQUEUE_LUA,
      2,
      PENDING_KEY,
      PROCESSING_KEY,
      now,
      JOB_PREFIX,
    )) as string | null;

    if (!id) return null;
    return this.getJob(id);
  }

  /** Mark a job as completed with the upstream response */
  async completeJob(
    id: string,
    result: ChatCompletionResponse,
  ): Promise<void> {
    const now = Date.now();
    await this.redis.hset(JOB_PREFIX + id, {
      status: "completed",
      result: JSON.stringify(result),
      updatedAt: String(now),
    });
    await this.redis.srem(PROCESSING_KEY, id);
    await this.redis.pexpire(
      JOB_PREFIX + id,
      this.config.completedTtlMs,
    );
  }

  /** Mark a job as permanently failed */
  async failJob(
    id: string,
    error: OpenAIErrorEnvelope,
    opts?: { trace?: import("../observability/trace.js").InteractionTrace },
  ): Promise<void> {
    const now = Date.now();
    const fields: Record<string, string> = {
      status: "failed",
      error: JSON.stringify(error),
      updatedAt: String(now),
    };
    if (opts?.trace) {
      fields.trace = JSON.stringify(opts.trace);
    }
    await this.redis.hset(JOB_PREFIX + id, fields);
    await this.redis.srem(PROCESSING_KEY, id);
    await this.redis.pexpire(
      JOB_PREFIX + id,
      this.config.completedTtlMs,
    );
  }

  /** Requeue a job for retry with backoff */
  async requeueJob(id: string, nextAttemptAt: number): Promise<void> {
    const now = Date.now();
    const data = await this.redis.hgetall(JOB_PREFIX + id);
    const attempts = parseInt(data.attempts ?? "0", 10) + 1;

    await this.redis.hset(JOB_PREFIX + id, {
      status: "pending",
      attempts: String(attempts),
      nextAttemptAt: String(nextAttemptAt),
      updatedAt: String(now),
    });
    await this.redis.srem(PROCESSING_KEY, id);
    await this.redis.zadd(PENDING_KEY, nextAttemptAt, id);
  }

  /** Recover stale processing jobs back to pending */
  async recoverStale(): Promise<string[]> {
    const ids = await this.redis.smembers(PROCESSING_KEY);
    const now = Date.now();
    const recovered: string[] = [];

    for (const id of ids) {
      const data = await this.redis.hgetall(JOB_PREFIX + id);
      if (!data || Object.keys(data).length === 0) {
        await this.redis.srem(PROCESSING_KEY, id);
        continue;
      }
      const updatedAt = parseInt(data.updatedAt ?? "0", 10);
      if (now - updatedAt > this.config.staleTimeoutMs) {
        await this.redis.hset(JOB_PREFIX + id, {
          status: "pending",
          updatedAt: String(now),
          nextAttemptAt: String(now),
        });
        await this.redis.srem(PROCESSING_KEY, id);
        await this.redis.zadd(PENDING_KEY, now, id);
        recovered.push(id);
      }
    }

    return recovered;
  }
}

// --- Serialization helpers ---

function serializeJob(job: QueueJob): Record<string, string> {
  return {
    id: job.id,
    status: job.status,
    model: job.model,
    request: JSON.stringify(job.request),
    result: job.result ? JSON.stringify(job.result) : "",
    error: job.error ? JSON.stringify(job.error) : "",
    attempts: String(job.attempts),
    maxAttempts: String(job.maxAttempts),
    createdAt: String(job.createdAt),
    updatedAt: String(job.updatedAt),
    nextAttemptAt: String(job.nextAttemptAt),
    correlationId: job.correlationId ?? "",
    trace: job.trace ? JSON.stringify(job.trace) : "",
  };
}

function deserializeJob(data: Record<string, string>): QueueJob {
  return {
    id: data.id,
    status: data.status as QueueJob["status"],
    model: data.model,
    request: JSON.parse(data.request),
    result: data.result ? JSON.parse(data.result) : null,
    error: data.error ? JSON.parse(data.error) : null,
    attempts: parseInt(data.attempts, 10),
    maxAttempts: parseInt(data.maxAttempts, 10),
    createdAt: parseInt(data.createdAt, 10),
    updatedAt: parseInt(data.updatedAt, 10),
    nextAttemptAt: parseInt(data.nextAttemptAt, 10),
    correlationId: data.correlationId || undefined,
    trace: data.trace ? JSON.parse(data.trace) : undefined,
  };
}
