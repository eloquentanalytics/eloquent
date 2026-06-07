import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Pool } from "pg";
import {
  claimNextJob,
  heartbeatClaim,
  deliverJob,
  releaseClaim,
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
