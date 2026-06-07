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

/**
 * §5.2.2 — the sync facade's wait budget expired with the job still in
 * a non-terminal status. The handler throws this so server.ts can emit
 * HTTP 202 with the pending envelope. It is NOT an error condition;
 * the job is healthy, the worker just hasn't delivered yet. Callers
 * retry by re-POSTing with the same Idempotency-Key (which replays the
 * same row into another wait cycle) or by polling GET /v1/jobs/{id}.
 */
export class JobPendingError extends Error {
  readonly job: JobRow;
  constructor(job: JobRow) {
    super("No worker delivered within the sync facade wait budget");
    this.name = "JobPendingError";
    this.job = job;
  }
}

export interface HandleArgs {
  request: ChatCompletionRequest;
  callerSpecialistId: string;
  specialistId: string;
  idempotencyKey: string | null;
}

/**
 * Post a job, block while DB-polling for delivery, return the delivered
 * result. The job is fulfilled by the worker specialist bound to the
 * row at INSERT (§2.2). The wait budget timeout is a soft signal — it
 * surfaces as JobPendingError which the server maps to HTTP 202, not
 * a hard failure.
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
    specialistId: args.specialistId,
    hasIdempotencyKey: !!args.idempotencyKey,
  });

  const job = await postJob(deps.pool, {
    callerSpecialistId: args.callerSpecialistId,
    specialistId: args.specialistId,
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

  // Non-terminal past wait budget: pending or in_progress. §5.2.2 says
  // emit 202 + pending envelope, not 504.
  throw new JobPendingError(final);
}

export { IdempotencyConflictError };
