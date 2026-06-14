import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Pool } from "pg";
import {
  fetchNext,
  heartbeatClaim,
  deliverJob,
  releaseClaim,
  postJob,
  getJob,
  cancelJob,
  clearSpecialistBinding,
  IdempotencyConflictError,
  JOB_MAX_DEADLINE_MS,
  type JobRow,
} from "./jobs.js";
import { getAuth } from "eloquentsurfaces/auth";
import {
  errorEnvelope,
  ChatCompletionRequestSchema,
  requestValidationHook,
} from "./server.js";
import { generateCorrelationId } from "./observability/context.js";

/**
 * §5.4–§5.7 of lib/jobs/spec/SPEC.md — worker-pull HTTP surface
 * AFTER the 1:1 collapse (task 42).
 *
 *   POST /v1/jobs/next                   — replaces /v1/jobs/claim; no body
 *   POST /v1/jobs/{id}/heartbeat         — no body
 *   POST /v1/jobs/{id}/result            — { result } | { error }
 *   POST /v1/jobs/{id}/release           — { reason }
 *
 * The worker specialist is taken from getAuth(c)?.specialistId (the shared
 * eloquentsurfaces/auth context set by src/server.ts, SPEC §4) — it is
 * never carried in the request body. There is no fencing token; the row's
 * bound specialist is the only writer.
 */
export interface WorkerRouteDeps {
  pool: Pool;
  claimWindowMs: number;
}

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    param: z.union([z.string(), z.null()]).optional(),
    code: z.union([z.string(), z.null()]).optional(),
  }),
});

// /v1/jobs/next takes no body — the specialist is taken from auth ctx.
// We declare an empty passthrough schema so Hono accepts requests with
// no body or an empty `{}` body equally.
const EmptyBodySchema = z.object({}).passthrough();

const FetchResponseSchema = z.object({
  id: z.string(),
  claim_expires_at: z.string(),
  request: z.record(z.string(), z.unknown()),
  deadline_at: z.string(),
});

const HeartbeatResponseSchema = z.object({
  claim_expires_at: z.string(),
});

// §5.6.1 — the OpenAI Chat Completions response schema the deliver gate
// validates a success `result` against. Shape-only: a structurally
// OpenAI-shaped body passes; provider sidecars (tool_calls, reasoning_content,
// grounding_metadata, citations, reasoning-token usage, anthropic content
// arrays) pass through via the passthroughs below. A non-conforming body is
// rejected with 400 + the OpenAI envelope, before any UPDATE.
const ResultChoiceSchema = z
  .object({
    index: z.number(),
    message: z
      .object({
        role: z.string(),
        // string content, a content-part array, or null (pure tool call).
        content: z
          .union([
            z.string(),
            z.array(z.record(z.string(), z.unknown())),
            z.null(),
          ])
          .optional(),
      })
      .passthrough(),
    // stop | tool_calls | length | content_filter | null. A complete body
    // may legitimately carry null; a missing finish_reason is rejected.
    finish_reason: z
      .enum(["stop", "tool_calls", "length", "content_filter"])
      .nullable(),
  })
  .passthrough();

const ResultUsageSchema = z
  .object({
    prompt_tokens: z.number(),
    completion_tokens: z.number(),
    total_tokens: z.number(),
  })
  .passthrough();

// §5.6.1 — non-empty choices[], optional usage, id/object/created/model and
// top-level provider sidecars pass through.
const OpenAIResponseSchema = z
  .object({
    choices: z.array(ResultChoiceSchema).min(1),
    usage: ResultUsageSchema.optional(),
  })
  .passthrough();

// §5.6 — body MUST contain exactly one of `result` or `error`. The
// pre-fix `z.union([...])` silently accepted the first matching variant,
// so a `{ result, error }` body wrote `delivered` and ignored the error.
// We model both keys as optional, then `.refine` enforces the XOR.
const DeliverBodySchema = z
  .object({
    result: OpenAIResponseSchema.optional(),
    error: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (b) => ("result" in b && b.result !== undefined) !== ("error" in b && b.error !== undefined),
    { message: "body must contain exactly one of `result` or `error`" },
  );

const ReleaseBodySchema = z.object({
  reason: z.string().min(1),
});

function readSpecialist(c: unknown): string | null {
  const id = getAuth(c as Parameters<typeof getAuth>[0])?.specialistId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * §5.6.1 — validation hook for POST /v1/jobs/{id}/result. A `result` that
 * fails the OpenAI response schema (non-object, missing/empty choices, a
 * choice missing index/message/finish_reason, a non-enum finish_reason, a
 * usage with non-numeric tokens) is rejected with `400` + the OpenAI error
 * envelope — before the deliver UPDATE, so the row is untouched. The error
 * variant of the body bypasses the result schema (the union's second arm).
 */
function deliveryValidationHook(
  result: { success: boolean; error?: { message?: string } },
  c: { json: (body: unknown, status: 400) => Response },
): Response | undefined {
  if (!result.success) {
    const message = result.error?.message
      ? `Result body is not OpenAI-shaped: ${result.error.message}`
      : "Result body is not OpenAI-shaped";
    return c.json(errorEnvelope(message, "invalid_request_error"), 400);
  }
  return undefined;
}

const fetchRoute = createRoute({
  method: "post",
  path: "/v1/jobs/next",
  request: {
    body: {
      content: { "application/json": { schema: EmptyBodySchema } },
      required: false,
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: FetchResponseSchema } },
      description: "Fetched the next pending job bound to this specialist (§5.4)",
    },
    204: { description: "Queue empty — no pending job available for this specialist" },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "No worker specialist resolved for this request",
    },
  },
});

const heartbeatRoute = createRoute({
  method: "post",
  path: "/v1/jobs/{id}/heartbeat",
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: {
      content: { "application/json": { schema: EmptyBodySchema } },
      required: false,
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: HeartbeatResponseSchema } },
      description: "Lease extended (§5.5)",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "No worker specialist resolved for this request",
    },
    409: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Row not bound to this specialist, or already terminal",
    },
  },
});

const ResultResponseSchema = z.object({
  id: z.string(),
  status: z.string(),
});

const resultRoute = createRoute({
  method: "post",
  path: "/v1/jobs/{id}/result",
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: DeliverBodySchema } } },
  },
  responses: {
    200: {
      content: { "application/json": { schema: ResultResponseSchema } },
      description: "Result accepted (§5.6); success → delivered, error → failed",
    },
    400: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Bad request — body must have exactly one of `result` or `error`",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "No worker specialist resolved for this request",
    },
    409: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Row not bound to this specialist, or already terminal",
    },
  },
});

const ReleaseResponseSchema = z.object({
  id: z.string(),
  status: z.string(),
});

const releaseRoute = createRoute({
  method: "post",
  path: "/v1/jobs/{id}/release",
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: ReleaseBodySchema } } },
  },
  responses: {
    200: {
      content: { "application/json": { schema: ReleaseResponseSchema } },
      description: "Lease released; row is back to 'pending' (specialist_id sticky, §5.7)",
    },
    400: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Bad request",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "No worker specialist resolved for this request",
    },
    409: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Row not bound to this specialist, or already terminal",
    },
  },
});

export function registerWorkerRoutes(
  app: OpenAPIHono,
  deps: WorkerRouteDeps,
): void {
  app.openapi(fetchRoute, async (c) => {
    const correlationId =
      (c.req.header("x-request-id") as string | undefined) ?? null;
    const specialistId = readSpecialist(c);
    if (!specialistId) {
      return c.json(
        errorEnvelope(
          "No worker specialist resolved for this key",
          "authentication_error",
        ),
        401,
      );
    }

    const job = await fetchNext(deps.pool, {
      specialistId,
      claimWindowMs: deps.claimWindowMs,
      correlationId,
    });
    if (!job) return c.body(null, 204);

    return c.json(
      {
        id: job.id,
        claim_expires_at: job.claim_expires_at!.toISOString(),
        request: job.request_json as unknown as Record<string, unknown>,
        deadline_at: job.deadline_at.toISOString(),
      },
      200,
    );
  });

  app.openapi(heartbeatRoute, async (c) => {
    const { id } = c.req.valid("param");
    const correlationId =
      (c.req.header("x-request-id") as string | undefined) ?? null;
    const specialistId = readSpecialist(c);
    if (!specialistId) {
      return c.json(
        errorEnvelope(
          "No worker specialist resolved for this key",
          "authentication_error",
        ),
        401,
      );
    }

    const row = await heartbeatClaim(deps.pool, {
      jobId: id,
      specialistId,
      claimWindowMs: deps.claimWindowMs,
      correlationId,
    });
    if (!row) {
      return c.json(
        errorEnvelope(
          "Row not bound to this specialist, or already terminal",
          "conflict",
        ),
        409,
      );
    }
    return c.json(
      { claim_expires_at: row.claim_expires_at!.toISOString() },
      200,
    );
  });

  app.openapi(resultRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const correlationId =
      (c.req.header("x-request-id") as string | undefined) ?? null;
    const specialistId = readSpecialist(c);
    if (!specialistId) {
      return c.json(
        errorEnvelope(
          "No worker specialist resolved for this key",
          "authentication_error",
        ),
        401,
      );
    }

    // §5.6 — the schema's refinement guarantees exactly one of
    // `result` / `error` is present here.
    const row =
      body.result !== undefined
        ? await deliverJob(deps.pool, {
            jobId: id,
            specialistId,
            result: body.result as never,
            correlationId,
          })
        : await deliverJob(deps.pool, {
            jobId: id,
            specialistId,
            error: body.error!,
            correlationId,
          });

    if (!row) {
      return c.json(
        errorEnvelope(
          "Row not bound to this specialist, or already terminal",
          "conflict",
        ),
        409,
      );
    }
    return c.json({ id: row.id, status: row.status }, 200);
  },
  // §5.6.1 — map a non-OpenAI-shaped result to 400 + the OpenAI envelope.
  deliveryValidationHook as never);

  app.openapi(releaseRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const correlationId =
      (c.req.header("x-request-id") as string | undefined) ?? null;
    const specialistId = readSpecialist(c);
    if (!specialistId) {
      return c.json(
        errorEnvelope(
          "No worker specialist resolved for this key",
          "authentication_error",
        ),
        401,
      );
    }

    const row = await releaseClaim(deps.pool, {
      jobId: id,
      specialistId,
      reason: body.reason,
      correlationId,
    });
    if (!row) {
      return c.json(
        errorEnvelope(
          "Row not bound to this specialist, or already terminal",
          "conflict",
        ),
        409,
      );
    }
    return c.json({ id: row.id, status: row.status }, 200);
  });
}

// ============================================================================
// §5.3, §5.8–§5.10 — Caller-facing async routes.
// ============================================================================

export interface ClientJobRouteDeps {
  pool: Pool;
  jobDeadlineMs: number;
}

// §5.2.4 / §5.3.2 — POST /v1/jobs shares the chat-completions request
// contract (single strict schema, identical validation on both facades),
// extended with §5.3's jobs-only `deadline_ms` override (positive int,
// clamped to JOB_MAX_DEADLINE_MS at the route). .extend keeps .strict():
// unknown top-level keys still reject 422.
const SubmitBodySchema = ChatCompletionRequestSchema.extend({
  deadline_ms: z.number().int().positive().optional(),
});

const PendingEnvelopeSchema = z.object({
  id: z.string(),
  object: z.literal("chat.completion.pending"),
  created: z.number(),
  status: z.string(),
  retry_after_ms: z.number().int().positive(),
  status_url: z.string(),
});

const submitRoute = createRoute({
  method: "post",
  path: "/v1/jobs",
  request: {
    body: { content: { "application/json": { schema: SubmitBodySchema } } },
  },
  responses: {
    202: {
      content: { "application/json": { schema: PendingEnvelopeSchema } },
      description: "Job accepted; poll status_url for completion (§5.3)",
    },
    400: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Bad request",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Unauthorized",
    },
    409: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Idempotency-Key collision with a different request body",
    },
    422: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description:
        "Request body failed the §5.2.4 contract (unknown top-level key, malformed/missing required field)",
    },
  },
});

const StatusResponseSchema = z.object({
  id: z.string(),
  status: z.string(),
  created_at: z.string(),
  claimed_at: z.string().nullable(),
  claim_expires_at: z.string().nullable(),
  deadline_at: z.string(),
});

const statusRoute = createRoute({
  method: "get",
  path: "/v1/jobs/{id}",
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      content: { "application/json": { schema: StatusResponseSchema } },
      description: "Job status (§5.8); no request_json or result_json included",
    },
    404: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Job not found",
    },
  },
});

const resultGetRoute = createRoute({
  method: "get",
  path: "/v1/jobs/{id}/result",
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      content: {
        "application/json": { schema: z.record(z.string(), z.unknown()) },
      },
      description: "Finished result_json (§5.9)",
    },
    409: {
      content: {
        "application/json": {
          schema: z.object({ status: z.string() }),
        },
      },
      description: "Job is not in a terminal state yet",
    },
    404: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Job not found",
    },
    502: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Worker reported a terminal failure (status='failed')",
    },
    504: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Job exceeded its deadline (status='expired')",
    },
  },
});

const cancelRoute = createRoute({
  method: "delete",
  path: "/v1/jobs/{id}",
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({ id: z.string(), status: z.string() }),
        },
      },
      description: "Cancel accepted (§5.10); idempotent on terminal rows",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "No caller specialist resolved for this key (§4.19)",
    },
    404: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description:
        "Job not found, OR principal not permitted (§5 status table merges these to avoid leaking existence)",
    },
  },
});

export function registerClientJobRoutes(
  app: OpenAPIHono,
  deps: ClientJobRouteDeps,
): void {
  // §5.3 async submit.
  app.openapi(submitRoute, async (c) => {
    const body = c.req.valid("json") as Record<string, unknown> & {
      specialist_id: string;
      deadline_ms?: number;
    };
    // §11.1 — correlation ID: extracted from x-request-id if present,
    // generated otherwise. Always a non-null string so x-eq-correlation-id
    // is stamped on every response (including 401).
    const correlationId: string =
      (c.req.header("x-request-id") as string | undefined) ??
      generateCorrelationId();
    const idempotencyKey = c.req.header("idempotency-key") ?? null;
    const callerSpecialistId = getAuth(c)?.specialistId ?? undefined;

    // §5.2.1/§11.1 — stamp x-eq-correlation-id on every response on
    // the /v1/jobs path, regardless of status (including 401). The
    // job-scoped headers are stamped once the row is known.
    c.header("x-eq-correlation-id", correlationId);

    if (!callerSpecialistId) {
      return c.json(
        errorEnvelope(
          "No caller specialist resolved for this key",
          "authentication_error",
        ),
        401,
      );
    }

    // §5.3 — `deadline_ms` body override clamped to JOB_MAX_DEADLINE_MS.
    const effectiveDeadlineMs = Math.min(
      body.deadline_ms ?? deps.jobDeadlineMs,
      JOB_MAX_DEADLINE_MS,
    );

    try {
      const { row, replayed } = await postJob(deps.pool, {
        callerSpecialistId,
        specialistId: body.specialist_id,
        idempotencyKey,
        request: body as never,
        deadlineMs: effectiveDeadlineMs,
        correlationId,
      });
      // §5.2.1/§5.3 — `x-eq-job-id` on every response after the row is
      // known; `x-eq-cache` is `hit` on an idempotency replay, `miss`
      // on a fresh insert.
      c.header("x-eq-job-id", row.id);
      c.header("x-eq-cache", replayed ? "hit" : "miss");
      // §5.18 — Retry-After on 202 = ceil(retry_after_ms / 1000).
      const retryAfterMs = 1000;
      c.header("Retry-After", Math.ceil(retryAfterMs / 1000).toString());
      return c.json(
        {
          id: row.id,
          object: "chat.completion.pending" as const,
          created: Math.floor(row.created_at.getTime() / 1000),
          status: row.status,
          retry_after_ms: retryAfterMs,
          status_url: `/v1/jobs/${row.id}`,
        },
        202,
      );
    } catch (err) {
      if (err instanceof IdempotencyConflictError) {
        return c.json(errorEnvelope(err.message, "invalid_request_error"), 409);
      }
      throw err;
    }
  },
  // §5.2.4 — map a failed request-body parse to 422 + the OpenAI envelope.
  requestValidationHook as never);

  // §5.8 status.
  app.openapi(statusRoute, async (c) => {
    const { id } = c.req.valid("param");
    const row = await getJob(deps.pool, id);
    if (!row) {
      return c.json(errorEnvelope("Not found", "invalid_request_error"), 404);
    }
    return c.json(
      {
        id: row.id,
        status: row.status,
        created_at: row.created_at.toISOString(),
        claimed_at: row.claimed_at?.toISOString() ?? null,
        claim_expires_at: row.claim_expires_at?.toISOString() ?? null,
        deadline_at: row.deadline_at.toISOString(),
      },
      200,
    );
  });

  // §5.9 finished body.
  app.openapi(resultGetRoute, async (c) => {
    const { id } = c.req.valid("param");
    const row = await getJob(deps.pool, id);
    if (!row) {
      return c.json(errorEnvelope("Not found", "invalid_request_error"), 404);
    }
    if (row.status === "delivered" && row.result_json) {
      return c.json(row.result_json as unknown as Record<string, unknown>, 200);
    }
    if (row.status === "failed") {
      const raw = row.error_json as
        | { error?: { type?: unknown; message?: unknown } }
        | null;
      const message =
        typeof raw?.error?.message === "string"
          ? raw.error.message
          : "Worker reported a failure";
      const type =
        typeof raw?.error?.type === "string" ? raw.error.type : "upstream_error";
      return c.json(errorEnvelope(message, type), 502);
    }
    if (row.status === "expired") {
      return c.json(errorEnvelope("Job exceeded its deadline", "timeout"), 504);
    }
    // pending | in_progress | cancelled → not terminal-or-deliverable for
    // the caller; report the current status without leaking the body.
    return c.json({ status: row.status }, 409);
  });

  // §5.10 cancel.
  app.openapi(cancelRoute, async (c) => {
    const { id } = c.req.valid("param");
    const correlationId =
      (c.req.header("x-request-id") as string | undefined) ?? null;
    const auth = getAuth(c);
    const requesterSpecialistId = auth?.specialistId ?? null;
    const isMaster = auth?.isMaster === true;

    // §4.19 — the requester must resolve to either a specialist (issued
    // key) or the master key. An unauthenticated request, or an issued
    // key whose row resolved with no specialist binding, gets the same
    // 401 envelope the worker routes use.
    if (!isMaster && requesterSpecialistId == null) {
      return c.json(
        errorEnvelope(
          "No caller specialist resolved for this key",
          "authentication_error",
        ),
        401,
      );
    }

    const existing = await getJob(deps.pool, id);
    if (!existing) {
      return c.json(errorEnvelope("Not found", "invalid_request_error"), 404);
    }

    // §4.19 caller binding. Master bypasses (§4.18). A mismatch is
    // reported as 404 — per the §5 status table, "row not found" and
    // "principal not permitted" are merged to avoid leaking existence.
    if (!isMaster && requesterSpecialistId !== existing.caller_specialist_id) {
      return c.json(errorEnvelope("Not found", "invalid_request_error"), 404);
    }

    const row = await cancelJob(deps.pool, {
      jobId: id,
      // For master callers we attribute the cancel to the row's caller
      // specialist (master has no specialist binding).
      requesterSpecialistId: requesterSpecialistId ?? existing.caller_specialist_id,
      correlationId,
    });
    if (!row) {
      return c.json(errorEnvelope("Not found", "invalid_request_error"), 404);
    }
    return c.json({ id: row.id, status: row.status }, 200);
  });
}

// ============================================================================
// §5.11.1 — GET /v1/admin/jobs — operator job inspector.
//
// Master-key-only. Cursor pagination by created_at DESC. Filters compose
// with AND. Returns the full row including request_json/result_json —
// operator visibility is broader than the caller-visible §5.8 status read.
// ============================================================================

export interface AdminInspectorRouteDeps {
  pool: Pool;
}

const JOB_STATUS_VALUES = [
  "pending",
  "in_progress",
  "delivered",
  "failed",
  "expired",
  "cancelled",
] as const;
const JobStatusSchema = z.enum(JOB_STATUS_VALUES);

// Zod schema for the query string. `status` may be repeated (Hono/zod-openapi
// gives us either a single string or string[] depending on how many query
// params share the name); normalize to a string[] before validating each
// element against the enum.
const AdminJobsQuerySchema = z.object({
  status: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((v) => (v === undefined ? undefined : Array.isArray(v) ? v : [v]))
    .pipe(z.array(JobStatusSchema).min(1).optional()),
  specialist_id: z.string().uuid().optional(),
  caller_specialist_id: z.string().uuid().optional(),
  before: z
    .string()
    .optional()
    .refine(
      (v) => v === undefined || !Number.isNaN(Date.parse(v)),
      "before must be an rfc3339 timestamp",
    ),
  limit: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : Number(v)))
    .pipe(
      z
        .number()
        .int()
        .min(1)
        .optional(),
    ),
});

const JobRowSchema = z
  .object({
    id: z.string(),
    caller_specialist_id: z.string(),
    specialist_id: z.string(),
    idempotency_key: z.string().nullable(),
    request_hash: z.string(),
    request_json: z.record(z.string(), z.unknown()),
    status: JobStatusSchema,
    claimed_at: z.string().nullable(),
    claim_expires_at: z.string().nullable(),
    claim_heartbeat_at: z.string().nullable(),
    result_json: z.record(z.string(), z.unknown()).nullable(),
    error_json: z.record(z.string(), z.unknown()).nullable(),
    deadline_at: z.string(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .passthrough();

const AdminJobsResponseSchema = z.object({
  jobs: z.array(JobRowSchema),
  next_before: z.string().nullable(),
});

const adminJobsRoute = createRoute({
  method: "get",
  path: "/v1/admin/jobs",
  request: { query: AdminJobsQuerySchema },
  responses: {
    200: {
      content: { "application/json": { schema: AdminJobsResponseSchema } },
      description:
        "Operator job inspector page (§5.11.1). Returns full rows including request_json and result_json.",
    },
    400: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Bad request — invalid query parameter",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Master key required",
    },
  },
});

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function serializeRow(row: JobRow): Record<string, unknown> {
  return {
    ...row,
    claimed_at: row.claimed_at?.toISOString() ?? null,
    claim_expires_at: row.claim_expires_at?.toISOString() ?? null,
    claim_heartbeat_at: row.claim_heartbeat_at?.toISOString() ?? null,
    deadline_at: row.deadline_at.toISOString(),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function registerAdminInspectorRoute(
  app: OpenAPIHono,
  deps: AdminInspectorRouteDeps,
): void {
  app.openapi(adminJobsRoute, async (c) => {
    // §5.11.1 master-only. The shared auth middleware resolves the master
    // ELOQUENT_API_KEY path to getAuth(c)?.isMaster === true; any issued
    // eqk- key resolves to false; an unauthenticated request resolves to
    // null. Treat anything other than a hard `true` as 401.
    const isMaster = getAuth(c)?.isMaster === true;
    if (!isMaster) {
      return c.json(
        errorEnvelope("Master key required", "authentication_error"),
        401,
      );
    }

    const query = c.req.valid("query");
    const limit = Math.min(query.limit ?? DEFAULT_LIMIT, MAX_LIMIT);

    const predicates: string[] = [];
    const values: unknown[] = [];
    const bind = (v: unknown): string => {
      values.push(v);
      return `$${values.length}`;
    };

    if (query.status && query.status.length > 0) {
      predicates.push(`status = ANY(${bind(query.status)}::text[])`);
    }
    if (query.specialist_id) {
      predicates.push(`specialist_id = ${bind(query.specialist_id)}`);
    }
    if (query.caller_specialist_id) {
      predicates.push(
        `caller_specialist_id = ${bind(query.caller_specialist_id)}`,
      );
    }
    if (query.before) {
      predicates.push(`created_at < ${bind(new Date(query.before))}`);
    }

    const where = predicates.length > 0 ? `WHERE ${predicates.join(" AND ")}` : "";
    const limitPlaceholder = bind(limit);

    const sql = `SELECT * FROM jobs ${where} ORDER BY created_at DESC LIMIT ${limitPlaceholder}`;

    const result = await deps.pool.query<JobRow>(sql, values);
    const rows = result.rows;

    const nextBefore =
      rows.length === limit ? rows[rows.length - 1].created_at.toISOString() : null;

    return c.json(
      {
        jobs: rows.map(serializeRow),
        next_before: nextBefore,
      } as unknown as z.infer<typeof AdminJobsResponseSchema>,
      200,
    );
  });
}

// ============================================================================
// §5.11.2 — PATCH /v1/admin/jobs/{id}/clear-specialist — operator escape hatch.
//
// Master-key-only. Clears the lease timestamps on a stuck non-terminal job
// and returns it to 'pending'. specialist_id is NOT cleared (binding is
// sticky per §2.2). Terminal jobs are rejected with 409.
// ============================================================================

export interface AdminClearSpecialistRouteDeps {
  pool: Pool;
}

const ClearSpecialistResponseSchema = z.object({
  id: z.string(),
  status: z.string(),
});

const clearSpecialistRoute = createRoute({
  method: "patch",
  path: "/v1/admin/jobs/{id}/clear-specialist",
  request: {
    params: z.object({ id: z.string().uuid() }),
  },
  responses: {
    200: {
      content: { "application/json": { schema: ClearSpecialistResponseSchema } },
      description:
        "Specialist binding cleared; job returned to 'pending' (§5.11.2). specialist_id is unchanged.",
    },
    401: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Master key required",
    },
    404: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Job not found",
    },
    409: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description:
        "Job is in a terminal state (delivered/failed/expired/cancelled); lease cannot be cleared",
    },
  },
});

export function registerAdminClearSpecialistRoute(
  app: OpenAPIHono,
  deps: AdminClearSpecialistRouteDeps,
): void {
  app.openapi(clearSpecialistRoute, async (c) => {
    // §5.11.2 master-only — consistent with §5.11.1.
    const isMaster = getAuth(c)?.isMaster === true;
    if (!isMaster) {
      return c.json(
        errorEnvelope("Master key required", "authentication_error"),
        401,
      );
    }

    const { id } = c.req.valid("param");
    const correlationId =
      (c.req.header("x-request-id") as string | undefined) ?? null;

    const outcome = await clearSpecialistBinding(deps.pool, {
      jobId: id,
      correlationId,
    });

    if (!outcome) {
      return c.json(errorEnvelope("Not found", "invalid_request_error"), 404);
    }

    if (outcome.terminal) {
      return c.json(
        errorEnvelope(
          `Job is already in a terminal state: ${outcome.row.status}`,
          "conflict",
        ),
        409,
      );
    }

    return c.json({ id: outcome.row.id, status: outcome.row.status }, 200);
  });
}
