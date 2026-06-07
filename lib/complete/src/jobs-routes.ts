import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Pool } from "pg";
import {
  claimNextJob,
  heartbeatClaim,
  deliverJob,
  releaseClaim,
  postJob,
  getJob,
  cancelJob,
  IdempotencyConflictError,
} from "./jobs.js";
import { errorEnvelope } from "./server.js";

/**
 * §5.4–§5.7 of lib/complete/spec/SPEC.md — worker-pull HTTP surface.
 *
 * Workers (kind='worker' specialists, gated at the auth middleware in
 * src/server.ts) call these routes to claim, heartbeat, deliver, and
 * voluntarily release jobs. The fencing token (claim_epoch) returned
 * by /v1/jobs/claim must be echoed on every subsequent operation.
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

const ClaimRequestSchema = z.object({
  claim_specialist_id: z.string().uuid(),
});

const ClaimResponseSchema = z.object({
  id: z.string(),
  /** §7.2 fencing token. Workers MUST echo on heartbeat / result / release. */
  claim_epoch: z.number().int().nonnegative(),
  claim_expires_at: z.string(),
  request: z.record(z.string(), z.unknown()),
  deadline_at: z.string(),
});

const HeartbeatBodySchema = z.object({
  claim_specialist_id: z.string().uuid(),
  claim_epoch: z.number().int().nonnegative(),
});

const HeartbeatResponseSchema = z.object({
  claim_expires_at: z.string(),
});

const DeliverBodySchema = z.union([
  z.object({
    claim_specialist_id: z.string().uuid(),
    claim_epoch: z.number().int().nonnegative(),
    result: z.record(z.string(), z.unknown()),
  }),
  z.object({
    claim_specialist_id: z.string().uuid(),
    claim_epoch: z.number().int().nonnegative(),
    error: z.record(z.string(), z.unknown()),
  }),
]);

const ReleaseBodySchema = z.object({
  claim_specialist_id: z.string().uuid(),
  claim_epoch: z.number().int().nonnegative(),
  reason: z.string().min(1),
});

const claimRoute = createRoute({
  method: "post",
  path: "/v1/jobs/claim",
  request: {
    body: {
      content: { "application/json": { schema: ClaimRequestSchema } },
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: ClaimResponseSchema } },
      description: "Claimed the next pending job (§5.4)",
    },
    204: { description: "Queue empty — no pending job available" },
    400: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Bad request",
    },
  },
});

const heartbeatRoute = createRoute({
  method: "post",
  path: "/v1/jobs/{id}/heartbeat",
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: HeartbeatBodySchema } } },
  },
  responses: {
    200: {
      content: { "application/json": { schema: HeartbeatResponseSchema } },
      description: "Lease extended (§5.5)",
    },
    400: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Bad request",
    },
    409: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Stale fencing token; the claim is no longer this worker's",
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
    409: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Stale fencing token; the claim is no longer this worker's",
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
      description: "Claim released; row is back to 'pending' (§5.7)",
    },
    400: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Bad request",
    },
    409: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Stale fencing token; the claim is no longer this worker's",
    },
  },
});

export function registerWorkerRoutes(
  app: OpenAPIHono,
  deps: WorkerRouteDeps,
): void {
  app.openapi(claimRoute, async (c) => {
    const body = c.req.valid("json");
    const correlationId =
      (c.req.header("x-request-id") as string | undefined) ?? null;

    const job = await claimNextJob(deps.pool, {
      claimSpecialistId: body.claim_specialist_id,
      claimWindowMs: deps.claimWindowMs,
      correlationId,
    });
    if (!job) return c.body(null, 204);

    return c.json(
      {
        id: job.id,
        claim_epoch: job.claim_epoch,
        claim_expires_at: job.claim_expires_at!.toISOString(),
        request: job.request_json as unknown as Record<string, unknown>,
        deadline_at: job.deadline_at.toISOString(),
      },
      200,
    );
  });

  app.openapi(heartbeatRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const correlationId =
      (c.req.header("x-request-id") as string | undefined) ?? null;

    const row = await heartbeatClaim(deps.pool, {
      jobId: id,
      claimSpecialistId: body.claim_specialist_id,
      claimEpoch: body.claim_epoch,
      claimWindowMs: deps.claimWindowMs,
      correlationId,
    });
    if (!row) {
      return c.json(
        errorEnvelope(
          "Claim no longer held by this specialist + epoch",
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

    const row =
      "result" in body
        ? await deliverJob(deps.pool, {
            jobId: id,
            claimSpecialistId: body.claim_specialist_id,
            claimEpoch: body.claim_epoch,
            result: body.result as never,
            correlationId,
          })
        : await deliverJob(deps.pool, {
            jobId: id,
            claimSpecialistId: body.claim_specialist_id,
            claimEpoch: body.claim_epoch,
            error: body.error,
            correlationId,
          });

    if (!row) {
      return c.json(
        errorEnvelope(
          "Claim no longer held by this specialist + epoch",
          "conflict",
        ),
        409,
      );
    }
    return c.json({ id: row.id, status: row.status }, 200);
  });

  app.openapi(releaseRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const correlationId =
      (c.req.header("x-request-id") as string | undefined) ?? null;

    const row = await releaseClaim(deps.pool, {
      jobId: id,
      claimSpecialistId: body.claim_specialist_id,
      claimEpoch: body.claim_epoch,
      reason: body.reason,
      correlationId,
    });
    if (!row) {
      return c.json(
        errorEnvelope(
          "Claim no longer held by this specialist + epoch",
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

const SubmitBodySchema = z.object({}).passthrough();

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
    404: {
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
      description: "Job not found",
    },
  },
});

export function registerClientJobRoutes(
  app: OpenAPIHono,
  deps: ClientJobRouteDeps,
): void {
  // §5.3 async submit.
  app.openapi(submitRoute, async (c) => {
    const body = c.req.valid("json") as Record<string, unknown>;
    const correlationId =
      (c.req.header("x-request-id") as string | undefined) ?? null;
    const idempotencyKey = c.req.header("idempotency-key") ?? null;
    const callerSpecialistId = (
      c as unknown as { get(k: string): unknown }
    ).get("callerSpecialistId") as string | undefined;

    if (!callerSpecialistId) {
      return c.json(
        errorEnvelope(
          "No caller specialist resolved for this key",
          "authentication_error",
        ),
        401,
      );
    }

    try {
      const row = await postJob(deps.pool, {
        callerSpecialistId,
        idempotencyKey,
        request: body as never,
        deadlineMs: deps.jobDeadlineMs,
        correlationId,
      });
      return c.json(
        {
          id: row.id,
          object: "chat.completion.pending" as const,
          created: Math.floor(row.created_at.getTime() / 1000),
          status: row.status,
          retry_after_ms: 1000,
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
  });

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
    // pending | claimed | cancelled → not terminal-or-deliverable for the
    // caller; report the current status without leaking the body.
    return c.json({ status: row.status }, 409);
  });

  // §5.10 cancel.
  app.openapi(cancelRoute, async (c) => {
    const { id } = c.req.valid("param");
    const correlationId =
      (c.req.header("x-request-id") as string | undefined) ?? null;
    const requesterSpecialistId =
      ((c as unknown as { get(k: string): unknown }).get(
        "callerSpecialistId",
      ) as string | undefined) ?? null;

    const existing = await getJob(deps.pool, id);
    if (!existing) {
      return c.json(errorEnvelope("Not found", "invalid_request_error"), 404);
    }
    const row = await cancelJob(deps.pool, {
      jobId: id,
      requesterSpecialistId: requesterSpecialistId ?? existing.caller_specialist_id,
      correlationId,
    });
    if (!row) {
      return c.json(errorEnvelope("Not found", "invalid_request_error"), 404);
    }
    return c.json({ id: row.id, status: row.status }, 200);
  });
}
