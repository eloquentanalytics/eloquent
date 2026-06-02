import type { HandlerDeps } from "../handler.js";
import { handleChatCompletion, UnknownModelError, InvalidModelIdError } from "../handler.js";
import { IncompatibleRequestError } from "../capabilities.js";
import { UpstreamError } from "../upstream/errors.js";
import type { QueueConfig, QueueJob } from "./types.js";
import { defaultQueueConfig, calculateBackoff } from "./types.js";
import type { RedisQueueClient } from "./client.js";
import type { Logger } from "pino";
import type { RequestContext } from "../observability/context.js";
import { TraceCollector } from "../observability/trace.js";

export interface QueueWorkerDeps {
  client: RedisQueueClient;
  handlerDeps: HandlerDeps;
  config?: Partial<QueueConfig>;
  logger?: Logger;
}

export class QueueWorker {
  private readonly client: RedisQueueClient;
  private readonly handlerDeps: HandlerDeps;
  private readonly config: QueueConfig;
  private readonly logger?: Logger;
  private running = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = 0;
  private drainResolve: (() => void) | null = null;

  constructor(deps: QueueWorkerDeps) {
    this.client = deps.client;
    this.handlerDeps = deps.handlerDeps;
    this.config = { ...defaultQueueConfig, ...deps.config };
    this.logger = deps.logger?.child({ component: "queue-worker" });
  }

  /** Start the worker poll loop. Recovers stale jobs first. */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.client.recoverStale();
    this.schedulePoll();
  }

  /** Stop the worker gracefully: stop polling, wait for in-flight to finish. */
  async stop(): Promise<void> {
    this.running = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.inFlight > 0) {
      await new Promise<void>((resolve) => {
        this.drainResolve = resolve;
      });
    }
  }

  get isRunning(): boolean {
    return this.running;
  }

  get inFlightCount(): number {
    return this.inFlight;
  }

  private schedulePoll(): void {
    if (!this.running) return;
    this.pollTimer = setTimeout(() => this.poll(), this.config.pollIntervalMs);
  }

  private async poll(): Promise<void> {
    if (!this.running) return;

    // Dequeue as many jobs as we have capacity for
    while (this.running && this.inFlight < this.config.maxConcurrency) {
      const job = await this.client.dequeue();
      if (!job) break;
      this.inFlight++;
      this.processJob(job).finally(() => {
        this.inFlight--;
        if (this.inFlight === 0 && this.drainResolve) {
          this.drainResolve();
          this.drainResolve = null;
        }
      });
    }

    this.schedulePoll();
  }

  private async processJob(job: QueueJob): Promise<void> {
    const correlationId = job.correlationId ?? job.id;
    const jobLogger = this.logger?.child({ jobId: job.id, correlationId });

    const ctx: RequestContext = {
      correlationId,
      logger: jobLogger ?? this.handlerDeps.logger!,
      jobId: job.id,
    };

    jobLogger?.info({ event: "job.start", model: job.model, attempt: job.attempts + 1 });

    try {
      const result = await handleChatCompletion(
        job.request,
        this.handlerDeps,
        ctx,
      );
      await this.client.completeJob(job.id, result);
      jobLogger?.info({ event: "job.complete" });
    } catch (err) {
      jobLogger?.error({
        event: "job.error",
        error: err instanceof Error ? err.message : String(err),
        retriable: this.isRetriable(err),
      });

      // Build trace for failure
      const collector = new TraceCollector(correlationId, job.request);
      const trace = collector.toTrace(err);

      if (this.isRetriable(err)) {
        const attempt = job.attempts + 1;
        if (attempt >= job.maxAttempts) {
          const message =
            err instanceof UpstreamError
              ? err.envelope.error.message
              : err instanceof Error
                ? err.message
                : "Unknown error";
          await this.client.failJob(job.id, {
            error: {
              message: `${message} after ${job.maxAttempts} attempts`,
              type: "rate_limit_error",
              param: null,
              code: null,
            },
          }, { trace });
          return;
        }
        const delay = calculateBackoff(attempt, this.config);
        const nextAttemptAt = Date.now() + delay;
        await this.client.requeueJob(job.id, nextAttemptAt);
      } else {
        const envelope =
          err instanceof UpstreamError
            ? err.envelope
            : {
                error: {
                  message:
                    err instanceof Error
                      ? err.message
                      : "Unknown error",
                  type: "invalid_request_error",
                  param: null,
                  code: null,
                },
              };
        await this.client.failJob(job.id, envelope, { trace });
      }
    }
  }

  private isRetriable(err: unknown): boolean {
    if (err instanceof UpstreamError) {
      if (err.status === 429) return true;
      if (err.status >= 500) return true;
      return false;
    }
    if (err instanceof InvalidModelIdError) return false;
    if (err instanceof UnknownModelError) return false;
    if (err instanceof IncompatibleRequestError) return false;
    // Network errors, etc. are retriable
    return true;
  }
}
