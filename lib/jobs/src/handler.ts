import type { Pool } from "pg";
import type { Logger } from "pino";
import type { ChatCompletionRequest, ChatCompletionResponse } from "./types.js";
import type { RequestContext } from "./observability/context.js";
import {
  applySyntheticSearch,
  requestedSearchFlags,
  NO_NATIVE_CAPS,
  type SearchBackend,
  type SearchResult,
  type TtlLru,
} from "./search/index.js";
import {
  postJob,
  waitForTerminal,
  IdempotencyConflictError,
  JOB_MAX_DEADLINE_MS,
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
  /**
   * §5.4/§5.5 synthetic-search backend (Brave by default). When present, a
   * caller request that asks for search (`web_search_options` or a
   * `web_search`-typed tool) has one search executed pre-post and its
   * results folded into the messages before the job row is stored. When
   * absent (no `BRAVE_API_KEY`), `web_search_options` passes through to the
   * worker verbatim and no synthetic search runs.
   */
  searchBackend?: SearchBackend;
  /** Optional shared in-memory result cache for the synthetic-search path. */
  searchCache?: TtlLru<SearchResult[]>;
}

export class JobExpiredError extends Error {
  readonly job: JobRow;
  /** §5.2.1/§5.3 `x-eq-cache` discriminator: true when the post was an idempotency replay. */
  readonly replayed: boolean;
  constructor(job: JobRow, replayed = false) {
    super("Job expired without delivery");
    this.name = "JobExpiredError";
    this.job = job;
    this.replayed = replayed;
  }
}

export class JobCancelledError extends Error {
  readonly job: JobRow;
  /** §5.2.1/§5.3 `x-eq-cache` discriminator: true when the post was an idempotency replay. */
  readonly replayed: boolean;
  constructor(job: JobRow, replayed = false) {
    super("Job cancelled by requestor");
    this.name = "JobCancelledError";
    this.job = job;
    this.replayed = replayed;
  }
}

export class JobFailedError extends Error {
  readonly job: JobRow;
  /** §5.2.1/§5.3 `x-eq-cache` discriminator: true when the post was an idempotency replay. */
  readonly replayed: boolean;
  constructor(job: JobRow, replayed = false) {
    super("Job failed during worker execution");
    this.name = "JobFailedError";
    this.job = job;
    this.replayed = replayed;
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
  /** §5.2.1/§5.3 `x-eq-cache` discriminator: true when the post was an idempotency replay. */
  readonly replayed: boolean;
  constructor(job: JobRow, replayed = false) {
    super("No worker delivered within the sync facade wait budget");
    this.name = "JobPendingError";
    this.job = job;
    this.replayed = replayed;
  }
}

export interface HandleArgs {
  request: ChatCompletionRequest;
  callerSpecialistId: string;
  specialistId: string;
  idempotencyKey: string | null;
  /**
   * §5.3 `deadline_ms` body override. When present, the effective
   * deadline is `min(deadlineMs, JOB_MAX_DEADLINE_MS)`; otherwise the
   * fallback is `deps.jobDeadlineMs`. The clamp lives here (and in the
   * §5.3 route) so the source-of-truth for the ceiling is in one place.
   */
  deadlineMs?: number;
}

/**
 * Successful sync-facade outcome — the worker delivered within the
 * wait budget. The wrapping shape (vs. a bare body) lets the
 * server.ts route stamp `x-eq-job-id` / `x-eq-cache` from the same
 * post-job context the handler already has, without a second DB
 * lookup.
 */
export interface ChatCompletionDelivered {
  response: ChatCompletionResponse;
  job: JobRow;
  replayed: boolean;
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
): Promise<ChatCompletionDelivered> {
  const log = ctx?.logger ?? deps.logger;
  const start = Date.now();

  log?.info({
    event: "complete.post",
    callerSpecialistId: args.callerSpecialistId,
    specialistId: args.specialistId,
    hasIdempotencyKey: !!args.idempotencyKey,
  });

  // §5.4/§5.5 — synthetic search runs at the job-post boundary, before the
  // row is stored. When a `searchBackend` is configured and the caller asked
  // for search (`web_search_options` or a `web_search`-typed tool), one Brave
  // call is made, its results are folded into the messages, and the native-
  // search fields are stripped so the bound worker runs a single search-free
  // turn over a request that already carries the grounding. The executor
  // never throws (every backend error degrades to the empty-note fallback),
  // so the sync facade is never failed by a search-provider hiccup. With no
  // backend, `web_search_options` passes through to the worker untouched.
  let request = args.request;
  if (deps.searchBackend) {
    const requested = requestedSearchFlags(request);
    if (requested.search) {
      const out = await applySyntheticSearch(
        request,
        NO_NATIVE_CAPS,
        requested,
        {
          backend: deps.searchBackend,
          ...(deps.searchCache ? { cache: deps.searchCache } : {}),
        },
      );
      request = out.request;
      log?.info({ event: "complete.search.applied" });
    }
  }

  // §5.3 effective deadline: body override clamped to the ceiling.
  const effectiveDeadlineMs = Math.min(
    args.deadlineMs ?? deps.jobDeadlineMs,
    JOB_MAX_DEADLINE_MS,
  );

  const { row: job, replayed } = await postJob(deps.pool, {
    callerSpecialistId: args.callerSpecialistId,
    specialistId: args.specialistId,
    idempotencyKey: args.idempotencyKey,
    request,
    deadlineMs: effectiveDeadlineMs,
    correlationId: ctx?.correlationId ?? null,
  });

  log?.info({ event: "complete.wait", jobId: job.id, status: job.status });

  const final = await waitForTerminal(deps.pool, job.id, {
    waitBudgetMs: deps.waitBudgetMs,
    pollIntervalMs: deps.pollIntervalMs,
  });

  if (!final) throw new JobPendingError(job, replayed);

  if (final.status === "delivered" && final.result_json) {
    log?.info({
      event: "complete.delivered",
      jobId: final.id,
      latencyMs: Date.now() - start,
    });
    return { response: final.result_json, job: final, replayed };
  }

  if (final.status === "expired") throw new JobExpiredError(final, replayed);
  if (final.status === "failed") throw new JobFailedError(final, replayed);
  if (final.status === "cancelled") throw new JobCancelledError(final, replayed);

  // Non-terminal past wait budget: pending or in_progress. §5.2.2 says
  // emit 202 + pending envelope, not 504.
  throw new JobPendingError(final, replayed);
}

export { IdempotencyConflictError };
