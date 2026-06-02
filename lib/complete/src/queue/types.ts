import type { ChatCompletionRequest, ChatCompletionResponse } from "../types.js";
import type { OpenAIErrorEnvelope } from "../upstream/errors.js";
import type { InteractionTrace } from "../observability/trace.js";

// --- Job Status ---

export type JobStatus = "pending" | "processing" | "completed" | "failed";

// --- Queue Job ---

export interface QueueJob {
  id: string;
  status: JobStatus;
  model: string;
  request: ChatCompletionRequest;
  result: ChatCompletionResponse | null;
  error: OpenAIErrorEnvelope | null;
  attempts: number;
  maxAttempts: number;
  createdAt: number;
  updatedAt: number;
  nextAttemptAt: number;
  correlationId?: string;
  trace?: InteractionTrace;
}

// --- Queue Config ---

export interface QueueConfig {
  maxAttempts: number;
  backoffBaseMs: number;
  backoffMultiplier: number;
  backoffCapMs: number;
  jitterFactor: number;
  pollIntervalMs: number;
  maxConcurrency: number;
  staleTimeoutMs: number;
  completedTtlMs: number;
}

export const defaultQueueConfig: QueueConfig = {
  maxAttempts: 10,
  backoffBaseMs: 5_000,
  backoffMultiplier: 2,
  backoffCapMs: 24 * 60 * 60 * 1_000, // 24h
  jitterFactor: 0.25,
  pollIntervalMs: 1_000,
  maxConcurrency: 5,
  staleTimeoutMs: 5 * 60 * 1_000, // 5min
  completedTtlMs: 24 * 60 * 60 * 1_000, // 24h
};

// --- Redis Interface (for DI / testing) ---

export interface RedisLike {
  hset(key: string, data: Record<string, string>): Promise<number>;
  hgetall(key: string): Promise<Record<string, string>>;
  zadd(key: string, score: number, member: string): Promise<number>;
  zrangebyscore(
    key: string,
    min: number | string,
    max: number | string,
    ...args: string[]
  ): Promise<string[]>;
  zrem(key: string, ...members: string[]): Promise<number>;
  sadd(key: string, ...members: string[]): Promise<number>;
  srem(key: string, ...members: string[]): Promise<number>;
  smembers(key: string): Promise<string[]>;
  pexpire(key: string, ms: number): Promise<number>;
  eval(
    script: string,
    numkeys: number,
    ...args: (string | number)[]
  ): Promise<unknown>;
}

// --- Backoff ---

export function calculateBackoff(
  attempt: number,
  config: Pick<
    QueueConfig,
    "backoffBaseMs" | "backoffMultiplier" | "backoffCapMs" | "jitterFactor"
  >,
  random: () => number = Math.random,
): number {
  const exponential =
    config.backoffBaseMs * Math.pow(config.backoffMultiplier, attempt - 1);
  const capped = Math.min(exponential, config.backoffCapMs);
  const jitter = 1 + (random() * 2 - 1) * config.jitterFactor;
  return Math.round(capped * jitter);
}
