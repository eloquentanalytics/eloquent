import type { Pool } from "pg";
import type { Logger } from "pino";
import type { ChatCompletionRequest, ChatCompletionResponse } from "./types.js";
import type { RequestContext } from "./observability/context.js";
import {
  postJob,
  waitForTerminal,
  IdempotencyConflictError,
  type JobRow,
} from "./jobs.js";

export interface HandlerDeps {
  pool: Pool;
  /** Total time a poster is willing to hold the connection open. */
  waitBudgetMs: number;
  /** Polling interval while waiting. */
  pollIntervalMs: number;
  /** Max overall job lifetime before auto-expiry. */
  jobDeadlineMs: number;
  logger?: Logger;
  eloquentApiKey?: string;
}

export class JobExpiredError extends Error {
  readonly job: JobRow;
  constructor(job: JobRow) {
    super("Job expired without delivery");
    this.name = "JobExpiredError";
    this.job = job;
  }
}

export class JobCancelledError extends Error {
  readonly job: JobRow;
  constructor(job: JobRow) {
    super("Job cancelled by requestor");
    this.name = "JobCancelledError";
    this.job = job;
  }
}

export class JobFailedError extends Error {
  readonly job: JobRow;
  constructor(job: JobRow) {
    super("Job failed during worker execution");
    this.name = "JobFailedError";
    this.job = job;
  }
}

export class JobPendingError extends Error {
  readonly job: JobRow;
  constructor(job: JobRow) {
    super("No claimer delivered within wait budget");
    this.name = "JobPendingError";
    this.job = job;
  }
}

export interface HandleArgs {
  request: ChatCompletionRequest;
  callerSpecialistId: string;
  idempotencyKey: string | null;
}

/**
 * Post a job, block while DB-polling for delivery, return the delivered
 * result. Complete does not know how the completion is produced; the job
 * is fulfilled by an external claimer agent that calls
 * /v1/internal/claim and /v1/internal/deliver.
 */
export async function handleChatCompletion(
  args: HandleArgs,
  deps: HandlerDeps,
  ctx?: RequestContext,
): Promise<ChatCompletionResponse> {
  const log = ctx?.logger ?? deps.logger;
  const start = Date.now();

  log?.info({
    event: "complete.post",
    callerSpecialistId: args.callerSpecialistId,
    hasIdempotencyKey: !!args.idempotencyKey,
  });

  const job = await postJob(deps.pool, {
    callerSpecialistId: args.callerSpecialistId,
    idempotencyKey: args.idempotencyKey,
    request: args.request,
    deadlineMs: deps.jobDeadlineMs,
  });

  log?.info({ event: "complete.wait", jobId: job.id, status: job.status });

  const final = await waitForTerminal(deps.pool, job.id, {
    waitBudgetMs: deps.waitBudgetMs,
    pollIntervalMs: deps.pollIntervalMs,
  });

  if (!final) throw new JobPendingError(job);

  if (final.status === "delivered" && final.result_json) {
    log?.info({
      event: "complete.delivered",
      jobId: final.id,
      latencyMs: Date.now() - start,
    });
    return final.result_json;
  }

  if (final.status === "expired") throw new JobExpiredError(final);
  if (final.status === "failed") throw new JobFailedError(final);
  if (final.status === "cancelled") throw new JobCancelledError(final);

  throw new JobPendingError(final);
}

export { IdempotencyConflictError };
